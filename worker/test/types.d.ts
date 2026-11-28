/// <reference types="@cloudflare/vitest-plugin/types" />

declare module "*.html?raw" {
  const content: string;
  export default content;
}
