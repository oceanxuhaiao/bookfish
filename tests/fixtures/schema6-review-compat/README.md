# schema 6 review compatibility fixture

Synthetic, isolated test library captured by R1.1 on 2026-11-30 from the
`Coopanion-sl-test` instance. It is not a user library and contains no account,
provider key, cookie or real novel text.

- `library.json`: schema 6, one synthetic book (`测试书·雾港 0.2.21`, 507 chars),
  two completed review jobs and two immutable articles.
- `history.sqlite`: the split history snapshot referenced by `library.json`,
  containing one committed task and one synthetic reflection episode.

Historical order: article v1 was saved with an empty episode snapshot; the
reflection episode was recorded later; article v2 cites it. Reopening the library
must keep v1 legal without changing either article.
