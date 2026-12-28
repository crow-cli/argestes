// oauth.js — atproto OAuth sign-in: handle → DID → PDS → PAR → redirect.
// Uses the official @atproto/oauth-client-browser (PKCE, DPoP, PAR); the
// tokens live in this browser's IndexedDB bound to a DPoP key. No server of
// ours is involved: the user lands on their own PDS to approve, wherever it is.
import { BrowserOAuthClient } from "@atproto/oauth-client-browser";
import { resolveHandle, setSession, clearSession } from "./pds.js";

// transition:generic = the old app-password level of access (needed to upload
// shard blobs and write science.argestes.shard records to the user's PDS).
export const SCOPE = "atproto transition:generic";

const loopbackHost = () => ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
export const oauthAvailable = () => location.protocol === "https:" || loopbackHost();

// Loopback dev (http://127.0.0.1:8081) uses atproto's localhost exception:
// metadata inline in the client_id, no metadata document fetch. Everywhere
// else the client_id is the metadata document hosted with the app.
export function clientId() {
  if (loopbackHost()) {
    const redirect = new URL(location.origin + "/");
    redirect.hostname = "127.0.0.1";
    return `http://localhost?${new URLSearchParams({ scope: SCOPE, redirect_uri: redirect.href })}`;
  }
  const host = location.hostname === "www.argestes.science" ? "argestes.science" : location.host;
  return `https://${host}/oauth-client-metadata.json`;
}

// Handles resolve via the configured PDS first (so dev handles like
// alice.test work), then the public AppView.
const handleResolver = {
  async resolve(handle) {
    try { return (await resolveHandle(handle)).did; } catch (_) { return null; }
  },
};

let clientPromise = null;
function getClient() {
  if (!clientPromise) {
    clientPromise = BrowserOAuthClient.load({
      clientId: clientId(),
      handleResolver,
      allowHttp: location.protocol === "http:",
    }).catch((e) => { clientPromise = null; throw e; });
  }
  return clientPromise;
}

let live = null;     // raw OAuthSession
let current = null;  // facade handed to the app: did, handle, pds, fetchHandler

async function adopt(session) {
  live = session;
  let handle = session.sub;
  try {
    const res = await session.fetchHandler("/xrpc/com.atproto.server.getSession");
    if (res.ok) { const d = await res.json(); if (d.handle) handle = d.handle; }
  } catch (_) {}
  let pds = "";
  try { pds = String((await session.getTokenInfo()).aud || "").replace(/\/$/, ""); } catch (_) {}
  current = {
    did: session.sub,
    handle,
    pds,
    fetchHandler: (path, init) => session.fetchHandler(path, init),
    signOut: () => session.signOut(),
  };
  setSession(current);
  return current;
}

// Restore an existing session, or finish the redirect callback. Resolves to
// {session, callback} or null when signed out.
export async function initOAuth() {
  if (!oauthAvailable()) return null;
  const client = await getClient();
  const result = await client.init();
  if (!result) { current = null; return null; }
  const session = await adopt(result.session);
  // init() returns {session} when restoring and {session, state} (possibly
  // null: we pass no app state) when it just processed a redirect callback.
  return { session, callback: result.state !== undefined };
}

// Start the redirect flow: resolves the handle to its DID/PDS, pushes the
// authorization request to the PDS's authorization server, and navigates the
// browser to the user's PDS login page. Does not resolve on success.
export async function signIn(handle) {
  const client = await getClient();
  await client.signIn(String(handle || "").trim().replace(/^@/, ""));
}

export async function signOut(did) {
  did = did || current?.did || live?.sub;
  try {
    if (did) {
      const client = await getClient();
      await client.revoke(did);
    }
  } finally {
    live = null;
    current = null;
    clearSession();
  }
}
