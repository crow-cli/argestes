// A self-contained Typst article whose figure, data table and appendix are
// atproto blobs referenced from the record's `assets` map.
#set document(title: "Figures as Blobs: Binary Assets in atproto Preprint Records", author: "Alice Example")
#set page(paper: "a4", margin: 2.2cm, numbering: "1")
#set text(font: "New Computer Modern", size: 11pt)
#set par(justify: true)

#align(center)[
  #text(size: 17pt, weight: "bold")[Figures as Blobs: Binary Assets in atproto Preprint Records]
  #v(0.4em)
  Alice Example · _Example Institute_
  #v(0.2em)
  #text(size: 9pt)[#datetime.today().display()]
]

#v(0.6em)
*Abstract.* A preprint is a record in the author's own repository, but a paper
is not only text: it has figures, data tables and appendices. Each of these is
stored as an atproto blob next to the record, under a path relative to the
manuscript root. A reader rebuilds that virtual filesystem before compiling, so
ordinary `#image(...)`, `#read(...)` and `#include(...)` calls resolve with no
server but the author's PDS.

= Storing a figure as a blob

Upload the bytes with `com.atproto.repo.uploadBlob`; the PDS answers with a
typed blob whose `ref.$link` is the CID of the content. Put that blob in the
record's `assets` map under the path the manuscript will use:

```json
"assets": {
  "figures/how-a-figure-travels.png": {
    "$type": "blob",
    "ref": { "$link": "bafkrei..." },
    "mimeType": "image/png",
    "size": 12345
  }
}
```

= Reading it back

The reader fetches each blob from the author's PDS with
`com.atproto.sync.getBlob?did=...&cid=...`, mounts the bytes in the compiler's
virtual filesystem, and compiles the manuscript. Nothing is uploaded to the
reader's machine and no third-party host is involved.

#figure(
  image("figures/how-a-figure-travels.png", width: 92%),
  caption: [The path of a binary asset. The record holds a typed blob
    reference; the bytes stay in the author's PDS and are fetched by CID.],
)

= Data and appendices

The same mechanism carries non-image files. The table below is built from a
CSV blob at compile time:

#let rows = csv("data/asset-sizes.csv")
#table(
  columns: (2.4fr, 1fr, 1fr),
  [*asset path*], [*mime type*], [*bytes*],
  ..rows.slice(1).flatten()
)

#include "chapters/closing.typ"
