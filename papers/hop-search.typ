// A self-contained Typst article (no package imports) — renders anywhere.
#set document(title: "Hop Search over Merkle Repos", author: "Alice Example")
#set page(paper: "a4", margin: 2.2cm, numbering: "1")
#set text(font: "New Computer Modern", size: 11pt)
#set par(justify: true)

#align(center)[
  #text(size: 17pt, weight: "bold")[Hop Search over Merkle Repos]
  #v(0.4em)
  Alice Example · _Example Institute_
  #v(0.2em)
  #text(size: 9pt)[#datetime.today().display()]
]

#v(0.6em)
*Abstract.* We sketch a browser-resident search strategy for a distributed
preprint index built on atproto. Each personal data server (PDS) commits its
records into a Merkle search tree (MST); a client can therefore verify any
answer against a signed root without trusting the indexer. We propose a
_PDS-hop_ traversal that expands a query frontier from repo to repo, caching
partial results so that similar queries resume where the last one stopped.

= Introduction

A preprint server need not be a server. On atproto the article is a record in
the author's own repository, and the repository is a signed Merkle tree. This
note asks what search looks like when the index is not a database you query but
a graph you walk.

= The Merkle property

Every PDS exposes its repository as a Merkle search tree. A record's inclusion
is a short proof against the root, and the root is signed by the repo's key.
Consequently a client that fetches a record can check it locally:

$ cal(R) = H("leaf" || k || v) quad "and" quad root = H("node" || cal(L) || cal(R)) $

== Hop expansion

Given a seed set of repos $S_0$, a query $q$ induces a frontier. At hop $h$ the
client reads the repos in $S_h$, scores their records against $q$, and admits
newly referenced repos into $S_(h+1)$. The walk terminates when the marginal
score falls below a threshold $tau$.

= Caching as a warm start

The site stores each completed walk as a cached frontier. A later, similar
query begins from the cached frontier instead of $S_0$, turning the index into
a memoized distributed computation rather than a centralized store.

= Conclusion

The heavy lifting — scoring, ranking, proof-checking — lives in the client as a
WASM binary. The backend is a thin cache of query frontiers. This is the shape
of a genuinely distributed scientific index.
