/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_API_BASE_URL?: string;
}

declare module "figma:asset/*" {
  const src: string;
  export default src;
}
