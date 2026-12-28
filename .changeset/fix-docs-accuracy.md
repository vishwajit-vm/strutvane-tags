---
"@strutvane/tags": patch
---

Correction to the 0.1.0 release notes: they listed `withoutTags` among the query helpers, but 0.1 ships only `withAnyTags` and `withAllTags`. `withoutTags` needs a framework seam (`whereDoesntHave`, RFC §9 gap 2) and is not in 0.1, as the README's "Not in 0.1" list says. The `400 tags_invalid_query` hint now names the real paging parameter, `cursor` (the `next_cursor` of the previous page), instead of `page`, which the API refuses.
