---
name: office
description: Create, read, edit, and validate Word, PowerPoint, and Excel files; render Office files and PDFs; convert or recalculate. Load first to enable document_render, document_convert, document_recalculate.
---

# Office tasks

`document_render`, `document_convert`, and `document_recalculate` become available on the next step; if one is missing later, load `office` again. Bundled Python includes `pypdf` for existing PDFs.

- python-docx, python-pptx, and openpyxl cannot open legacy `.doc`, `.ppt`, or `.xls` files; convert them with `document_convert` first.
- Word: change text inside runs; assigning `paragraph.text` drops the paragraph's run formatting. Chinese, Japanese, and Korean text needs a `w:eastAsia` font in addition to `run.font.name`.
- PowerPoint: python-pptx cannot measure whether text fits its box; render changed slides to check overflow and overlap.
- Excel: openpyxl writes formulas without calculated values; use `document_recalculate` when results must show. Writing a pandas DataFrame over an existing workbook drops its other sheets, formulas, and formatting.
- Inspect package structure, check package health, or edit content in place — `office-tools`, used together with this skill: block-level docx reading, comments, tracked changes accept/reject, pptx inventory, layout checks, slide reorder/duplicate/cleanup, xlsx inventory, package checks, contact sheets.

Keep the original file unless the user asks to replace it.

## Chinese fonts

Use 宋体 for Chinese body text and 黑体 for Chinese headings unless the user or an existing document chooses other fonts; Word on Windows and macOS both display them. When a render reports only these fonts in `missingFonts`, that is LibreOffice's normal fallback and does not affect how the user's Word or PowerPoint shows the file: do not replace them with platform-specific fonts such as Songti SC or Heiti SC, and do not render again for this reason.
