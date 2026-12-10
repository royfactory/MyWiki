export declare const COMPRESSIBLE: Set<string>;
export declare function precompress(dir: string): { count: number; raw: number; br: number };
export declare function pickEncoding(
  header: string | string[] | undefined,
  file: string,
): { name: 'br' | 'gzip'; path: string } | null;
