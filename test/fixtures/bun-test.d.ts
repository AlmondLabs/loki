declare module "bun:test" {
  type TestBody = () => unknown;
  type TestOptions = number | { timeout?: number };
  interface TestFn {
    (name: string, fn: TestBody, timeout?: TestOptions): void;
    (name: string, options: { timeout?: number }, fn: TestBody): void;
  }

  export interface EachCallable<Result> {
    <const Row extends readonly unknown[]>(
      cases: readonly Row[],
    ): (name: string, fn: (...args: Row extends readonly [...infer Items] ? Items : Row) => unknown, timeout?: TestOptions) => Result;
    <Row>(cases: readonly Row[]): (name: string, fn: (arg: Row) => unknown, timeout?: TestOptions) => Result;
  }

  export interface TestApi extends TestFn {
    skip: TestFn;
    only: TestFn;
    skipIf(condition: unknown): TestFn;
    runIf(condition: unknown): TestFn;
    each: EachCallable<void>;
  }

  export interface SuiteApi {
    (name: string, fn: () => unknown): void;
    skip(name: string, fn: () => unknown): void;
    only(name: string, fn: () => unknown): void;
    each: EachCallable<void>;
  }

  export interface ExpectMatchers<Actual> {
    readonly not: ExpectMatchers<Actual>;
    readonly resolves: AsyncExpectMatchers<Awaited<Actual>>;
    readonly rejects: AsyncExpectMatchers<unknown>;
    toBe(expected: unknown): void;
    toEqual(expected: unknown): void;
    toStrictEqual(expected: unknown): void;
    toMatchObject(expected: Record<string, unknown> | object): void;
    toContain(expected: unknown): void;
    toContainEqual(expected: unknown): void;
    toMatch(expected: string | RegExp): void;
    toThrow(expected?: string | RegExp | Error | (new (...args: never[]) => Error)): void;
    toBeDefined(): void;
    toBeUndefined(): void;
    toBeNull(): void;
    toBeTruthy(): void;
    toBeFalsy(): void;
    toBeGreaterThan(expected: number | bigint): void;
    toBeGreaterThanOrEqual(expected: number | bigint): void;
    toBeLessThan(expected: number | bigint): void;
    toBeLessThanOrEqual(expected: number | bigint): void;
    toBeCloseTo(expected: number, precision?: number): void;
    toBeInstanceOf(expected: abstract new (...args: never[]) => unknown): void;
    toBeTypeOf(expected: "bigint" | "boolean" | "function" | "number" | "object" | "string" | "symbol" | "undefined"): void;
    toHaveLength(expected: number): void;
    toHaveProperty(keyPath: string | readonly unknown[], value?: unknown): void;
    toHaveBeenCalled(): void;
    toHaveBeenCalledTimes(times: number): void;
    toHaveBeenCalledWith(...args: unknown[]): void;
    toHaveBeenLastCalledWith(...args: unknown[]): void;
    toHaveBeenNthCalledWith(nthCall: number, ...args: unknown[]): void;
    toHaveReturnedWith(value: unknown): void;
  }

  export interface AsyncExpectMatchers<Actual> {
    readonly not: AsyncExpectMatchers<Actual>;
    toBe(expected: unknown): Promise<void>;
    toEqual(expected: unknown): Promise<void>;
    toStrictEqual(expected: unknown): Promise<void>;
    toMatchObject(expected: Record<string, unknown> | object): Promise<void>;
    toContain(expected: unknown): Promise<void>;
    toContainEqual(expected: unknown): Promise<void>;
    toMatch(expected: string | RegExp): Promise<void>;
    toThrow(expected?: string | RegExp | Error | (new (...args: never[]) => Error)): Promise<void>;
    toBeDefined(): Promise<void>;
    toBeUndefined(): Promise<void>;
    toBeNull(): Promise<void>;
    toBeTruthy(): Promise<void>;
    toBeFalsy(): Promise<void>;
    toBeGreaterThan(expected: number | bigint): Promise<void>;
    toBeGreaterThanOrEqual(expected: number | bigint): Promise<void>;
    toBeLessThan(expected: number | bigint): Promise<void>;
    toBeLessThanOrEqual(expected: number | bigint): Promise<void>;
    toBeCloseTo(expected: number, precision?: number): Promise<void>;
    toBeInstanceOf(expected: abstract new (...args: never[]) => unknown): Promise<void>;
    toBeTypeOf(expected: "bigint" | "boolean" | "function" | "number" | "object" | "string" | "symbol" | "undefined"): Promise<void>;
    toHaveLength(expected: number): Promise<void>;
    toHaveProperty(keyPath: string | readonly unknown[], value?: unknown): Promise<void>;
  }

  interface AsymmetricMatcher {
    readonly asymmetricMatch: (other: unknown) => boolean;
  }

  export interface ExpectApi {
    <Actual>(actual: Actual, message?: string): ExpectMatchers<Actual>;
    any(constructor: abstract new (...args: never[]) => unknown): unknown;
    anything(): AsymmetricMatcher;
    arrayContaining(array: readonly unknown[]): AsymmetricMatcher;
    objectContaining(obj: Record<string, unknown> | object): AsymmetricMatcher;
    stringContaining(str: string): AsymmetricMatcher;
    stringMatching(matcher: string | RegExp): AsymmetricMatcher;
    poll<Actual>(fn: () => Actual, options?: { timeout?: number; interval?: number; message?: string }): AsyncExpectMatchers<Awaited<Actual>>;
  }

  export interface MockResult {
    type: "return" | "throw" | "incomplete";
    value: unknown;
  }

  export interface MockState<Args extends unknown[]> {
    calls: Args[];
    results: MockResult[];
    lastCall?: Args;
  }

  export interface Mock<Args extends unknown[] = unknown[], Return = unknown> {
    (...args: Args): Return;
    mock: MockState<Args>;
    mockImplementation(fn: (...args: Args) => Return): this;
    mockImplementationOnce(fn: (...args: Args) => Return): this;
    mockReturnValue(value: Return): this;
    mockReturnValueOnce(value: Return): this;
    mockResolvedValue(value: Awaited<Return>): this;
    mockResolvedValueOnce(value: Awaited<Return>): this;
    mockRejectedValue(value: unknown): this;
    mockRejectedValueOnce(value: unknown): this;
    mockClear(): this;
    mockReset(): this;
    mockRestore(): void;
  }

  export interface WaitForOptions {
    timeout?: number;
    interval?: number;
  }

  export interface FakeTimersOptions {
    now?: number | Date;
    toFake?: string[];
  }

  export interface ViApi {
    fn(): Mock;
    fn<Fn extends (...args: never[]) => unknown>(implementation?: Fn): Mock<Parameters<Fn>, ReturnType<Fn>>;
    fn<Args extends unknown[] = unknown[], Return = unknown>(implementation?: (...args: Args) => Return): Mock<Args, Return>;
    spyOn<Target extends object, Key extends keyof Target>(
      target: Target,
      key: Key,
    ): Target[Key] extends (...args: infer Args) => infer Return ? Mock<Args, Return> : Mock;
    mock(path: string, factory?: () => unknown): void;
    doMock(path: string, factory?: () => unknown): void;
    doUnmock(path: string): void;
    importActual<Module = Record<string, unknown>>(path: string): Promise<Module>;
    hoisted<Value>(factory: () => Value): Value;
    stubGlobal(name: string, value: unknown): ViApi;
    unstubAllGlobals(): ViApi;
    stubEnv(name: string, value: string): ViApi;
    unstubAllEnvs(): ViApi;
    useFakeTimers(options?: FakeTimersOptions): ViApi;
    useRealTimers(): ViApi;
    setSystemTime(date?: number | string | Date): ViApi;
    advanceTimersByTime(ms: number): ViApi;
    advanceTimersByTimeAsync(ms: number): Promise<ViApi>;
    resetModules(): ViApi;
    restoreAllMocks(): ViApi;
    clearAllMocks(): ViApi;
    resetAllMocks(): ViApi;
    waitFor<Value>(callback: () => Value | Promise<Value>, options?: number | WaitForOptions): Promise<Value>;
  }

  export const describe: SuiteApi;
  export const test: TestApi;
  export const it: TestApi;
  export const beforeEach: (fn: () => unknown, timeout?: number) => void;
  export const afterEach: (fn: () => unknown, timeout?: number) => void;
  export const beforeAll: (fn: () => unknown, timeout?: number) => void;
  export const afterAll: (fn: () => unknown, timeout?: number) => void;
  export const expect: ExpectApi;
  export const vi: ViApi;
}
