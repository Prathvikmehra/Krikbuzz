export interface SwRequestLike {
  method: string;
  url: string;
  hasAuthorization?: boolean;
  headers?: {
    get(name: string): string | null;
  };
}

export type SwCacheStrategy =
  | 'navigate-app-shell'
  | 'cache-first'
  | 'api-network-first'
  | 'network-only';

export function shouldIntercept(reqInfo: SwRequestLike, selfOrigin: string): boolean;
export function strategyFor(urlOrPath: string, mode?: string): SwCacheStrategy;
