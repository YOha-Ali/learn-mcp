-- Migration 0012: an index for search by meaning.
--
-- Without an index, Postgres compares the question with EVERY passage (a
-- sequential scan). That is exact, and fast while the table is small. HNSW
-- (a graph of near neighbours) finds the closest vectors without comparing
-- them all, at the price of being approximate: it can miss a true neighbour.
--
-- At a few dozen passages the planner correctly prefers the scan, so this index
-- is used only once the table grows. scripts/explain-search.mjs shows both
-- plans. The opclass must match the operator: vector_cosine_ops goes with <=>.

create index policy_passages_embedding_idx
  on policy_passages using hnsw (embedding vector_cosine_ops);

create index products_description_embedding_idx
  on products using hnsw (description_embedding vector_cosine_ops);

-- Search by words: for codes and names that embeddings blur.
create index products_words_idx
  on products using gin (to_tsvector('simple', name || ' ' || coalesce(description, '')));
