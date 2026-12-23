#import "../shared.typ": *

#set document(title: "Building Agentic Systems — The Anatomy of an Agent")

#html.elem("style")[#google-fonts #book-css]

#html.elem("div", attrs: (class: "container"))[
  #html.elem("nav", attrs: (class: "toc"))[
    #html.elem("h2")[Contents]
    #html.elem("ul")[
      #toc-item([Introduction], "./01_intro.html")
      #toc-item([The Anatomy of an Agent], "./02_anatomy.html", active: true)
      #toc-item([Protocols], "./03_protocols.html")
    ]
  ]

  #html.elem("main", attrs: (class: "content"))[
    #chapter-nav(
      prev: (url: "./01_intro.html", title: [Introduction]),
      next: (url: "./03_protocols.html", title: [Protocols])
    )
    #include "../content/02_anatomy.typ"
    #chapter-nav(
      prev: (url: "./01_intro.html", title: [Introduction]),
      next: (url: "./03_protocols.html", title: [Protocols])
    )
  ]
]
