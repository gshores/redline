// pako 1 ships no types. Only what versions.ts uses.
declare module "pako" {
  interface Inflate {
    push(data: Uint8Array, last: boolean): boolean;
    onData(chunk: Uint8Array): void;
    err: number;
    result: Uint8Array;
  }
  const pako: {
    Inflate: new (options?: { chunkSize?: number }) => Inflate;
    deflate(data: Uint8Array, options?: { level?: number }): Uint8Array;
  };
  export default pako;
}
