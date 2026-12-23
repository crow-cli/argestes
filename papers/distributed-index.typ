// Uses the arkheion arXiv-style template from Typst Universe.
#import "@preview/arkheion:0.1.0": arkheion

#show: arkheion.with(
  title: "A Note on Distributed Preprint Indexing",
  authors: (
    (name: "Bob Example", email: "bob@example.com", affiliation: "Example Lab"),
  ),
  abstract: [
    We describe a minimal, client-side architecture for a machine-friendly
    preprint index on atproto. Articles are Typst source stored as records in
    authors' personal data servers; a lightweight site renders them in the
    browser and caches query frontiers. No central database is required.
  ],
  keywords: ("atproto", "preprints", "distributed search", "typst"),
  date: "December 2026",
)

= Motivation

The output of research is increasingly a document, not a website. A preprint
server that speaks the same format as the author — Typst — and stores the
source verbatim is machine-readable by construction.

= Architecture

The system has three parts:

+ *Storage.* Each article is one record in the author's PDS.
+ *Rendering.* A WASM Typst compiler in the browser produces the view.
+ *Discovery.* A relay lists repos holding the paper collection; the client
  reads each PDS directly.

== Record shape

A paper record carries `title`, `authors`, `abstract`, `categories`, the raw
`typst` source, and a `createdAt` timestamp. The AT-URI is a stable citation.

= Outlook

Search can be pushed into the client as a hop traversal over the distributed
repo graph, with the site acting only as a warm-start cache. We leave the
index distribution back into PDS records to future work.
