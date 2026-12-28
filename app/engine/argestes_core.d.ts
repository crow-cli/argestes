/* tslint:disable */
/* eslint-disable */

export class SearchIndex {
    free(): void;
    [Symbol.dispose](): void;
    /**
     * Add a document; returns its numeric id.
     */
    add_doc(did: string, rkey: string, title: string, body: string): number;
    clear(): void;
    doc_count(): number;
    constructor();
    /**
     * Query the index; returns a JSON array of {did, rkey, title, score}
     * sorted by descending score.
     */
    search(query: string, limit: number): string;
    term_count(): number;
}

/**
 * Build every non-empty AKXS1 bucket shard from docs JSON. Returns
 * `[{bucket, summary, blob (base64), bloom (base64)}]`.
 */
export function build_shards(docs_json: string): string;

/**
 * CIDv1 (dag-cbor codec) for encoded bytes.
 */
export function cid_for_dag_cbor(data: Uint8Array): string;

/**
 * CIDv1 (raw codec) for blob bytes.
 */
export function cid_for_raw(data: Uint8Array): string;

/**
 * Encode a JSON record value to canonical DAG-CBOR bytes (for inspection/tests).
 */
export function encode_dag_cbor_json(value_json: string): Uint8Array | undefined;

/**
 * Parse a `sync.getRepo` CAR (full or `since=rev` diff) into JSON:
 * `{did, rev, root, commit, records:[{collection, rkey, key, cid, value}], missing:[key]}`.
 * Every block in the CAR is hash-checked against its CID before use.
 */
export function parse_repo_diff(car_bytes: Uint8Array): string;

/**
 * Record proven by a `sync.getRecord` CAR for `key`, as JSON `{cid, value}`;
 * "{}" if the key is absent or the proof does not verify.
 */
export function proof_record(car_bytes: Uint8Array, key: string): string;

/**
 * Summary of a proof CAR as JSON, or "{}" if it does not parse.
 */
export function proof_summary(car_bytes: Uint8Array): string;

/**
 * Sorted unique bucket ids for a query's terms, as a JSON array.
 */
export function query_buckets(query: string): string;

/**
 * Bucket id for a term: `u16_le(sha256(term)) % 256` (= first hash byte).
 */
export function shard_bucket(term: string): number;

/**
 * BM25 search inside one AKXS1 shard blob → `[{uri, cid, title, score}]`.
 */
export function shard_search(shard_bytes: Uint8Array, query: string, limit: number): string;

/**
 * Validate an AKXS1 shard blob → `{docs, terms, bytes}` or "{}".
 */
export function shard_summary(shard_bytes: Uint8Array): string;

/**
 * Tokenize text the way the index does (lowercase, crude plural fold) →
 * JSON array of terms.
 */
export function tokenize_text(text: string): string;

/**
 * Verify a `sync.getRecord` CAR (for a missing rkey) proves `key` is absent.
 */
export function verify_absence_proof(car_bytes: Uint8Array, key: string): boolean;

/**
 * Verify a `com.atproto.sync.getRecord` CAR proves `key` maps to
 * `expected_value_cid` under the commit root (and the record block is present).
 */
export function verify_inclusion_proof(car_bytes: Uint8Array, key: string, expected_value_cid: string): boolean;

/**
 * Verify blob bytes against a raw-codec CID.
 */
export function verify_raw_cid(data: Uint8Array, cid: string): boolean;

/**
 * Canonically DAG-CBOR-encode a JSON record value and check it hashes to
 * `cid` (the cid a PDS returns alongside the record).
 */
export function verify_record_cid(value_json: string, cid: string): boolean;

export type InitInput = RequestInfo | URL | Response | BufferSource | WebAssembly.Module;

export interface InitOutput {
    readonly memory: WebAssembly.Memory;
    readonly build_shards: (a: number, b: number) => [number, number];
    readonly cid_for_dag_cbor: (a: number, b: number) => [number, number];
    readonly cid_for_raw: (a: number, b: number) => [number, number];
    readonly encode_dag_cbor_json: (a: number, b: number) => [number, number];
    readonly parse_repo_diff: (a: number, b: number) => [number, number];
    readonly proof_record: (a: number, b: number, c: number, d: number) => [number, number];
    readonly proof_summary: (a: number, b: number) => [number, number];
    readonly query_buckets: (a: number, b: number) => [number, number];
    readonly shard_bucket: (a: number, b: number) => number;
    readonly shard_search: (a: number, b: number, c: number, d: number, e: number) => [number, number];
    readonly shard_summary: (a: number, b: number) => [number, number];
    readonly tokenize_text: (a: number, b: number) => [number, number];
    readonly verify_absence_proof: (a: number, b: number, c: number, d: number) => number;
    readonly verify_inclusion_proof: (a: number, b: number, c: number, d: number, e: number, f: number) => number;
    readonly verify_raw_cid: (a: number, b: number, c: number, d: number) => number;
    readonly verify_record_cid: (a: number, b: number, c: number, d: number) => number;
    readonly __wbg_searchindex_free: (a: number, b: number) => void;
    readonly searchindex_add_doc: (a: number, b: number, c: number, d: number, e: number, f: number, g: number, h: number, i: number) => number;
    readonly searchindex_clear: (a: number) => void;
    readonly searchindex_doc_count: (a: number) => number;
    readonly searchindex_new: () => number;
    readonly searchindex_search: (a: number, b: number, c: number, d: number) => [number, number];
    readonly searchindex_term_count: (a: number) => number;
    readonly __wbindgen_externrefs: WebAssembly.Table;
    readonly __wbindgen_malloc: (a: number, b: number) => number;
    readonly __wbindgen_realloc: (a: number, b: number, c: number, d: number) => number;
    readonly __wbindgen_free: (a: number, b: number, c: number) => void;
    readonly __wbindgen_start: () => void;
}

export type SyncInitInput = BufferSource | WebAssembly.Module;

/**
 * Instantiates the given `module`, which can either be bytes or
 * a precompiled `WebAssembly.Module`.
 *
 * @param {{ module: SyncInitInput }} module - Passing `SyncInitInput` directly is deprecated.
 *
 * @returns {InitOutput}
 */
export function initSync(module: { module: SyncInitInput } | SyncInitInput): InitOutput;

/**
 * If `module_or_path` is {RequestInfo} or {URL}, makes a request and
 * for everything else, calls `WebAssembly.instantiate` directly.
 *
 * @param {{ module_or_path: InitInput | Promise<InitInput> }} module_or_path - Passing `InitInput` directly is deprecated.
 *
 * @returns {Promise<InitOutput>}
 */
export default function __wbg_init (module_or_path?: { module_or_path: InitInput | Promise<InitInput> } | InitInput | Promise<InitInput>): Promise<InitOutput>;
