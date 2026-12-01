// WebMCP（AIエージェント操作対応）ルール
// Chrome提案のWebMCP仕様（origin trial・実験段階）への対応度を機械判定する。
// 宣言型: <form toolname tooldescription toolautosubmit toolparamdescription>
// 命令型: document.modelContext.registerTool(...)

import type { RuleResult } from "../../../shared/types";
import type { PageModel } from "../fetch/preprocess";

const CAT = "agent_readiness" as const;

export function webmcpRules(page: PageModel): RuleResult[] {
  const out: RuleResult[] = [];
  const push = (
    id: string,
    status: "pass" | "warn" | "fail",
    evidence: string
  ) => out.push({ id, category: CAT, status, evidence });

  const forms = page.forms;

  // 操作対象となるフォームの存在（フォームが無くてもregisterToolで非フォーム操作をツール化できるため fail ではなく warn）
  push(
    "agent.forms",
    forms.length > 0 ? "pass" : "warn",
    forms.length > 0
      ? `操作対象となりうるフォーム ${forms.length}件`
      : "フォームが見つかりません。問い合わせ・検索等のフォーム設置か、registerTool() による操作のツール化を検討してください"
  );

  if (forms.length === 0) {
    if (page.registerToolFound) {
      push(
        "agent.imperative",
        "pass",
        "registerTool() によるツール登録を検出"
      );
    } else {
      push(
        "agent.imperative",
        "fail",
        "フォームもregisterTool()も検出されませんでした"
      );
    }
    return out;
  }

  // 宣言型API（form の toolname/tooldescription）
  const named = forms.filter((f) => f.toolname);
  const described = forms.filter((f) => f.tooldescription);
  const both = forms.filter((f) => f.toolname && f.tooldescription);
  push(
    "agent.declarative_tools",
    both.length === forms.length
      ? "pass"
      : both.length > 0
        ? "warn"
        : "fail",
    both.length === forms.length
      ? `全 ${forms.length} フォームに toolname/tooldescription が宣言されています`
      : both.length > 0
        ? `${both.length}/${forms.length} フォームのみWebMCP宣言あり（toolname: ${named.length}, tooldescription: ${described.length}）`
        : "toolname/tooldescription を持つフォームがありません"
  );

  // toolautosubmit
  const auto = forms.filter((f) => f.toolautosubmit).length;
  push(
    "agent.autosubmit",
    both.length === 0
      ? "warn"
      : auto > 0
        ? "pass"
        : "warn",
    both.length === 0
      ? "WebMCP宣言がないため toolautosubmit の評価対象がありません"
      : auto > 0
        ? `${auto} フォームに toolautosubmit（エージェントが送信まで代行可能）`
        : "toolautosubmit がありません（エージェントは入力後に送信をユーザーへ委ねます）"
  );

  // 命令型API（registerTool）
  push(
    "agent.imperative",
    page.registerToolFound ? "pass" : "fail",
    page.registerToolFound
      ? "document.modelContext.registerTool() を検出"
      : "document.modelContext.registerTool() が見つかりません"
  );

  // フィールドの name 属性（スキーマ合成の材料）
  const fields = forms.flatMap((f) => f.fields);
  const namedFields = fields.filter((f) => f.name);
  push(
    "agent.field_names",
    fields.length === 0
      ? "warn"
      : namedFields.length === fields.length
        ? "pass"
        : namedFields.length > 0
          ? "warn"
          : "fail",
    fields.length === 0
      ? "入力欄がありません"
      : `name属性のある入力欄 ${namedFields.length}/${fields.length}`
  );

  // パラメータ説明（toolparamdescription または label）
  const describedFields = fields.filter((f) => f.paramDescription || f.label);
  push(
    "agent.field_descriptions",
    fields.length === 0
      ? "warn"
      : describedFields.length === fields.length
        ? "pass"
        : describedFields.length > 0
          ? "warn"
          : "fail",
    fields.length === 0
      ? "入力欄がありません"
      : `意味が分かる入力欄（toolparamdescription/label） ${describedFields.length}/${fields.length}`
  );

  // 送信先（action）と送信ボタン
  const withAction = forms.filter((f) => f.action || f.method);
  push(
    "agent.form_action",
    withAction.length === forms.length
      ? "pass"
      : withAction.length > 0
        ? "warn"
        : "warn",
    withAction.length === forms.length
      ? "全フォームに送信先（action/method）があります"
      : `送信先のあるフォーム ${withAction.length}/${forms.length}（JS送信のみの場合は命令型registerToolが必要です）`
  );

  const withSubmit = forms.filter((f) => f.submitLabel !== null);
  push(
    "agent.submit_control",
    withSubmit.length === forms.length ? "pass" : "warn",
    `送信ボタンが識別できるフォーム ${withSubmit.length}/${forms.length}`
  );

  return out;
}
