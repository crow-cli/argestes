#!/bin/bash
set -e

echo "=== Building HTML Book ==="
typst compile --root . --features html -f html index.typ
typst compile --root . --features html -f html chapters/01_intro.typ
typst compile --root . --features html -f html chapters/02_anatomy.typ
typst compile --root . --features html -f html chapters/03_protocols.typ

echo "=== Building PDF Book ==="
typst compile --root . book_pdf.typ

echo "=== Done ==="
echo "  HTML: index.html + chapters/*.html"
echo "  PDF:  book_pdf.pdf"
