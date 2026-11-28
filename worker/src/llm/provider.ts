import type { ZodType, ZodTypeDef } from "zod";

// ZodSchema<T>相当。.catch()付きスキーマはinput型がunknownになるため
// 第3型パラメータを緩めている
export interface LLMProvider {
  generateJSON<T>(
    schema: ZodType<T, ZodTypeDef, unknown>,
    system: string,
    user: string
  ): Promise<T>;
}
