# Retrieval eval

<!-- eval:results -->

### Recall@5 and MRR by query kind

| Query kind | Queries | keyword R@5 | keyword MRR | vector R@5 | vector MRR | hybrid R@5 | hybrid MRR |
| --- | --- | --- | --- | --- | --- | --- | --- |
| exact | 25 | 1.000 | 0.980 | 1.000 | 0.980 | 1.000 | 0.980 |
| paraphrase | 26 | 0.308 | 0.244 | 0.308 | 0.244 | 0.308 | 0.244 |
| cross_lingual | 27 | 0.111 | 0.096 | 0.111 | 0.096 | 0.111 | 0.096 |
| short_ja | 12 | 0.292 | 0.333 | 0.292 | 0.333 | 0.292 | 0.333 |
| all positive | 90 | 0.439 | 0.416 | 0.439 | 0.416 | 0.439 | 0.416 |

### Negative queries (no relevant note)

| Mode | Negative queries | Empty results | Mean results |
| --- | --- | --- | --- |
| keyword | 12 | 6 | 5.0 |
| vector | 12 | 6 | 5.0 |
| hybrid | 12 | 6 | 5.0 |

<!-- /eval:results -->
