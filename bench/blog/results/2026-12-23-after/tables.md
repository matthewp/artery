### CPU time per request (Cloudflare analytics)

| Route | App | Invocations | p50 ms | p90 ms | p99 ms | p99.9 ms |
|---|---|--:|--:|--:|--:|--:|
| `GET /hello` | Artery | 1201 | 0.17 | 0.25 | 0.46 | 0.73 |
| `GET /hello` | TypeScript | 1200 | 0.12 | 0.16 | 0.34 | 0.62 |
| | **Artery ÷ TS** | | **1.42×** | 1.54× | 1.35× | 1.18× |
| `GET /` (50 posts from D1) | Artery | 1205 | 0.82 | 1.27 | 2.64 | 10.58 |
| `GET /` (50 posts from D1) | TypeScript | 1244 | 0.66 | 1.04 | 2.48 | 7.01 |
| | **Artery ÷ TS** | | **1.23×** | 1.22× | 1.06× | 1.51× |
| `GET /post/:slug` (~20 KB Markdown) | Artery | 1200 | 1.03 | 1.55 | 2.88 | 3.75 |
| `GET /post/:slug` (~20 KB Markdown) | TypeScript | 1208 | 2.65 | 4.19 | 11.38 | 24.32 |
| | **Artery ÷ TS** | | **0.39×** | 0.37× | 0.25× | 0.15× |
| `POST /api/posts` (JSON + D1 insert) | Artery | 1228 | 0.72 | 0.97 | 2.64 | 5.14 |
| `POST /api/posts` (JSON + D1 insert) | TypeScript | 1190 | 0.63 | 0.83 | 2.34 | 4.20 |
| | **Artery ÷ TS** | | **1.14×** | 1.17× | 1.13× | 1.22× |

### Comments: one message to 100 sockets (in the DO) (Workers Logs, whole milliseconds)

| App | Messages | mean CPU ms | p50 | p90 | p99 | p99.9 | CPU ms: messages | wall p50 ms |
|---|--:|--:|--:|--:|--:|--:|---|--:|
| Artery | 1200 | 3.24 | 3 | 4 | 11 | 43 | 1: 4, 2: 405, 3: 514, 4: 169, 5: 38, 6: 29, 7: 12, 8: 8, 9: 6, 10: 3, 11: 3, 14: 1, 16: 1, 17: 2, 21: 1, 24: 1, 25: 1, 43: 1, 45: 1 | 23 |
| TypeScript | 1200 | 1.54 | 1 | 2 | 5 | 32 | 1: 816, 2: 317, 3: 35, 4: 18, 5: 4, 6: 3, 7: 2, 17: 1, 18: 2, 32: 1, 79: 1 | 22 |
| **Artery ÷ TS** | | **2.11×** | | | | | | |

### Comments: one message to 1 socket (in the DO) (Workers Logs, whole milliseconds)

| App | Messages | mean CPU ms | p50 | p90 | p99 | p99.9 | CPU ms: messages | wall p50 ms |
|---|--:|--:|--:|--:|--:|--:|---|--:|
| Artery | 1200 | 0.12 | 0 | 0 | 2 | 5 | 0: 1093, 1: 92, 2: 5, 3: 7, 4: 1, 5: 1, 7: 1 | 18 |
| TypeScript | 1200 | 0.00 | 0 | 0 | 0 | 2 | 0: 1197, 1: 1, 2: 2 | 15 |
| **Artery ÷ TS** | | **27.80×** | | | | | | |

### Wall time, memory and GC per request (Cloudflare analytics)

| Route | App | wall p50 ms | wall p99 ms | memory p50 MB | wasm memory p50 MB | GC p99 ms |
|---|---|--:|--:|--:|--:|--:|
| `GET /hello` | Artery | 0.34 | 0.81 | 3.4 | 1.2 | 0.00 |
| `GET /hello` | TypeScript | 0.29 | 0.59 | 5.6 | 0.0 | 0.00 |
| `GET /` (50 posts from D1) | Artery | 47.31 | 89.00 | 4.5 | 1.2 | 0.83 |
| `GET /` (50 posts from D1) | TypeScript | 49.36 | 74.28 | 5.1 | 0.0 | 0.59 |
| `GET /post/:slug` (~20 KB Markdown) | Artery | 47.82 | 84.09 | 9.2 | 2.6 | 1.15 |
| `GET /post/:slug` (~20 KB Markdown) | TypeScript | 53.67 | 89.79 | 14.0 | 0.0 | 0.84 |
| `POST /api/posts` (JSON + D1 insert) | Artery | 47.09 | 73.88 | 6.6 | 2.6 | 0.00 |
| `POST /api/posts` (JSON + D1 insert) | TypeScript | 63.93 | 95.54 | 3.9 | 0.0 | 1.03 |

### Client time from one machine (secondary)

Time to first byte for HTTP routes; for comments, from sending to the last of the 100 sockets receiving it.

| Route | App | n | p50 ms | p90 ms | p99 ms |
|---|---|--:|--:|--:|--:|
| `GET /hello` | Artery | 1200 | 40.1 | 66.8 | 282.8 |
| `GET /hello` | TypeScript | 1200 | 41.4 | 64.7 | 189.3 |
| `GET /` (50 posts from D1) | Artery | 1200 | 90.5 | 117.8 | 198.2 |
| `GET /` (50 posts from D1) | TypeScript | 1200 | 94.5 | 121.8 | 202.4 |
| `GET /post/:slug` (~20 KB Markdown) | Artery | 1200 | 92.2 | 126.1 | 198.4 |
| `GET /post/:slug` (~20 KB Markdown) | TypeScript | 1200 | 101.6 | 158.1 | 262.9 |
| `POST /api/posts` (JSON + D1 insert) | Artery | 1200 | 84.3 | 112.5 | 215.0 |
| `POST /api/posts` (JSON + D1 insert) | TypeScript | 1200 | 103.4 | 136.0 | 232.0 |
| Comments: one message to 100 sockets (in the DO) | Artery | 1200 | 89.0 | 142.1 | 375.7 |
| Comments: one message to 100 sockets (in the DO) | TypeScript | 1200 | 98.6 | 151.2 | 375.1 |
| Comments: one message to 1 socket (in the DO) | Artery | 1200 | 0.0 | 0.0 | 0.0 |
| Comments: one message to 1 socket (in the DO) | TypeScript | 1200 | 0.0 | 0.0 | 0.0 |

### First request after a deploy

| Round | App | Path | Deploy startup ms | Startup CPU ms | Request CPU ms | Wall ms | Client ms |
|--:|---|---|--:|--:|--:|--:|--:|
| 1 | Artery | /hello | 14 | 14.93 | 0.89 | 1.05 | 153.1 |
| 1 | TypeScript | /hello | 39 | 0.00 | 2.03 | 2.23 | 143.1 |
| 2 | TypeScript | /post/… | 45 | 39.78 | 25.65 | 80.84 | 434.8 |
| 2 | Artery | /post/… | 13 | 34.16 | 15.18 | 83.53 | 354.5 |
| 3 | Artery | /hello | 19 | 17.15 | 0.99 | 1.24 | 210.2 |
| 3 | TypeScript | /hello | 32 | 62.83 | 2.28 | 2.51 | 196.2 |
| 4 | TypeScript | /post/… | 43 | 40.92 | 38.60 | 100.18 | 245.7 |
| 4 | Artery | /post/… | 16 | 17.10 | 13.57 | 73.26 | 202.8 |
| 5 | Artery | /hello | 13 | 19.74 | 0.83 | 1.04 | 137.8 |
| 5 | TypeScript | /hello | 49 | 68.79 | 2.77 | 3.71 | 208 |
| 6 | TypeScript | /post/… | 26 | 45.17 | 29.55 | 85.06 | 361.1 |
| 6 | Artery | /post/… | 10 | 18.41 | 15.73 | 90.42 | 306.3 |
| 7 | Artery | /hello | 15 | 16.30 | 0.93 | 1.13 | 209.8 |
| 7 | TypeScript | /hello | 35 | 49.88 | 2.19 | 2.41 | 218.2 |
| 8 | TypeScript | /post/… | 31 | 46.81 | 33.46 | 91.52 | 244.7 |
| 8 | Artery | /post/… | 14 | 17.33 | 14.26 | 93.00 | 237.4 |
| 9 | Artery | /hello | 12 | 25.59 | 1.17 | 2.03 | 240 |
| 9 | TypeScript | /hello | 58 | 39.42 | 1.51 | 1.71 | 190.6 |
| 10 | TypeScript | /post/… | 29 | 46.66 | 49.45 | 110.68 | 283.4 |
| 10 | Artery | /post/… | 14 | 18.33 | 12.55 | 94.07 | 323.6 |
