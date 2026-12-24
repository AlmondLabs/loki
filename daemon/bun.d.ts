declare module "bun:sqlite" {
  export type SqlQueryBindings = string | bigint | number | boolean | Uint8Array | null;

  export interface Changes {
    changes: number;
    lastInsertRowid: number | bigint;
  }

  export interface Statement<ReturnType = unknown, ParamsType extends SqlQueryBindings[] = SqlQueryBindings[]> {
    all(...params: ParamsType): ReturnType[];
    get(...params: ParamsType): ReturnType | null;
    run(...params: ParamsType): Changes;
    finalize(): void;
  }

  export interface DatabaseOptions {
    readonly?: boolean;
    create?: boolean;
    readwrite?: boolean;
    safeIntegers?: boolean;
    strict?: boolean;
  }

  export class Database {
    constructor(filename?: string, options?: DatabaseOptions | number);
    exec(query: string): void;
    prepare<ReturnType = unknown, ParamsType extends SqlQueryBindings[] = SqlQueryBindings[]>(query: string): Statement<ReturnType, ParamsType>;
    query<ReturnType = unknown, ParamsType extends SqlQueryBindings[] = SqlQueryBindings[]>(query: string): Statement<ReturnType, ParamsType>;
    close(throwOnError?: boolean): void;
  }
}

interface BunBuildArtifact {
  path: string;
  kind: string;
  text(): Promise<string>;
}

interface BunBuildLog {
  level: string;
  message: string;
}

interface BunBuildConfig {
  entrypoints: string[];
  outdir?: string;
  target?: "browser" | "bun" | "node";
  format?: "esm" | "cjs" | "iife";
  minify?: boolean | { whitespace?: boolean; identifiers?: boolean; syntax?: boolean };
  external?: string[];
  packages?: "bundle" | "external";
  define?: Record<string, string>;
  naming?: string | { entry?: string; chunk?: string; asset?: string };
  sourcemap?: "none" | "linked" | "inline" | "external";
  footer?: string;
  banner?: string;
  metafile?: boolean;
}

interface BunBuildOutput {
  outputs: BunBuildArtifact[];
  success: boolean;
  logs: BunBuildLog[];
  metafile?: { inputs: Record<string, unknown>; outputs: Record<string, unknown> };
}

declare const Bun: {
  build(config: BunBuildConfig): Promise<BunBuildOutput>;
};
