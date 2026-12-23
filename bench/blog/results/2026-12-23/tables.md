### CPU time per request (Cloudflare analytics)

| Route | App | Invocations | p50 ms | p90 ms | p99 ms | p99.9 ms |
|---|---|--:|--:|--:|--:|--:|
| `GET /hello` | Artery | 1200 | 0.25 | 0.40 | 0.72 | 7.87 |
| `GET /hello` | TypeScript | 1200 | 0.14 | 0.24 | 0.50 | 2.54 |
| | **Artery ÷ TS** | | **1.82×** | 1.65× | 1.46× | 3.10× |
| `GET /` (50 posts from D1) | Artery | 1199 | 1.05 | 1.78 | 3.86 | 5.86 |
| `GET /` (50 posts from D1) | TypeScript | 1202 | 0.70 | 1.22 | 2.84 | 8.50 |
| | **Artery ÷ TS** | | **1.50×** | 1.46× | 1.36× | 0.69× |
| `GET /post/:slug` (~20 KB Markdown) | Artery | 1214 | 1.15 | 1.83 | 3.47 | 6.62 |
| `GET /post/:slug` (~20 KB Markdown) | TypeScript | 1218 | 3.06 | 4.65 | 11.25 | 22.59 |
| | **Artery ÷ TS** | | **0.38×** | 0.39× | 0.31× | 0.29× |
| `POST /api/posts` (JSON + D1 insert) | Artery | 1190 | 0.78 | 1.09 | 3.51 | 7.04 |
| `POST /api/posts` (JSON + D1 insert) | TypeScript | 1161 | 0.65 | 0.96 | 5.22 | 8.45 |
| | **Artery ÷ TS** | | **1.20×** | 1.13× | 0.67× | 0.83× |

### Comments: one message to 100 sockets (in the DO) (Workers Logs, whole milliseconds)

| App | Messages | mean CPU ms | p50 | p90 | p99 | p99.9 | CPU ms: messages | wall p50 ms |
|---|--:|--:|--:|--:|--:|--:|---|--:|
| Artery | 1200 | 2.42 | 2 | 3 | 5 | 21 | 1: 16, 2: 865, 3: 226, 4: 53, 5: 29, 6: 5, 7: 1, 9: 1, 14: 1, 15: 1, 21: 1, 24: 1 | 20 |
| TypeScript | 1200 | 1.38 | 1 | 2 | 5 | 17 | 1: 909, 2: 252, 3: 8, 4: 18, 5: 7, 7: 1, 15: 1, 16: 1, 17: 2, 42: 1 | 19 |
| **Artery ÷ TS** | | **1.75×** | | | | | | |

### Comments: one message to 1 socket (in the DO) (Workers Logs, whole milliseconds)

| App | Messages | mean CPU ms | p50 | p90 | p99 | p99.9 | CPU ms: messages | wall p50 ms |
|---|--:|--:|--:|--:|--:|--:|---|--:|
| Artery | 1200 | 0.04 | 0 | 0 | 1 | 4 | 0: 1175, 1: 15, 2: 6, 3: 2, 4: 1, 5: 1 | 16 |
| TypeScript | 1200 | 0.00 | 0 | 0 | 0 | 1 | 0: 1196, 1: 3, 2: 1 | 15 |
| **Artery ÷ TS** | | **8.40×** | | | | | | |

### Wall time, memory and GC per request (Cloudflare analytics)

| Route | App | wall p50 ms | wall p99 ms | memory p50 MB | wasm memory p50 MB | GC p99 ms |
|---|---|--:|--:|--:|--:|--:|
| `GET /hello` | Artery | 0.45 | 1.86 | 4.4 | 2.4 | 0.00 |
| `GET /hello` | TypeScript | 0.33 | 1.74 | 4.7 | 0.0 | 0.00 |
| `GET /` (50 posts from D1) | Artery | 43.26 | 82.92 | 7.5 | 2.5 | 1.40 |
| `GET /` (50 posts from D1) | TypeScript | 52.07 | 102.87 | 8.3 | 0.0 | 0.91 |
| `GET /post/:slug` (~20 KB Markdown) | Artery | 41.12 | 81.94 | 6.2 | 1.4 | 1.31 |
| `GET /post/:slug` (~20 KB Markdown) | TypeScript | 55.66 | 90.80 | 13.1 | 0.0 | 1.09 |
| `POST /api/posts` (JSON + D1 insert) | Artery | 52.57 | 81.36 | 6.7 | 2.6 | 1.91 |
| `POST /api/posts` (JSON + D1 insert) | TypeScript | 64.87 | 144.96 | 5.2 | 0.0 | 2.04 |

### Client time from one machine (secondary)

Time to first byte for HTTP routes; for comments, from sending to the last of the 100 sockets receiving it.

| Route | App | n | p50 ms | p90 ms | p99 ms |
|---|---|--:|--:|--:|--:|
| `GET /hello` | Artery | 1200 | 41.0 | 54.8 | 128.4 |
| `GET /hello` | TypeScript | 1200 | 42.0 | 56.1 | 160.2 |
| `GET /` (50 posts from D1) | Artery | 1200 | 91.2 | 109.8 | 154.9 |
| `GET /` (50 posts from D1) | TypeScript | 1200 | 93.3 | 110.5 | 177.6 |
| `GET /post/:slug` (~20 KB Markdown) | Artery | 1200 | 80.5 | 98.1 | 146.0 |
| `GET /post/:slug` (~20 KB Markdown) | TypeScript | 1200 | 100.5 | 117.6 | 180.1 |
| `POST /api/posts` (JSON + D1 insert) | Artery | 1200 | 94.4 | 109.4 | 181.4 |
| `POST /api/posts` (JSON + D1 insert) | TypeScript | 1200 | 103.1 | 120.6 | 252.6 |
| Comments: one message to 100 sockets (in the DO) | Artery | 1200 | 91.1 | 112.6 | 373.6 |
| Comments: one message to 100 sockets (in the DO) | TypeScript | 1200 | 87.5 | 109.3 | 349.4 |
| Comments: one message to 1 socket (in the DO) | Artery | 1200 | 0.0 | 0.0 | 0.0 |
| Comments: one message to 1 socket (in the DO) | TypeScript | 1200 | 0.0 | 0.0 | 0.0 |

### First request after a deploy

| Round | App | Path | Deploy startup ms | Startup CPU ms | Request CPU ms | Wall ms | Client ms |
|--:|---|---|--:|--:|--:|--:|--:|
| 1 | Artery | /hello | 10 | 14.91 | 1.13 | 1.35 | 123.9 |
| 1 | TypeScript | /hello | 36 | 77.52 | 9.61 | 101.56 | 247.6 |
| 2 | TypeScript | /post/… | 43 | 67.78 | 33.99 | 91.64 | 329.7 |
| 2 | Artery | /post/… | 22 | 14.72 | 15.31 | 89.74 | 242.6 |
| 3 | Artery | /hello | 18 | 15.19 | 1.05 | 1.23 | 168.5 |
| 3 | TypeScript | /hello | 47 | 43.03 | 2.25 | 2.44 | 176.4 |
| 4 | TypeScript | /post/… | 35 | 41.87 | 29.41 | 81.95 | 217.9 |
| 4 | Artery | /post/… | 17 | 16.80 | 11.15 | 100.81 | 234.5 |
| 5 | Artery | /hello | 11 | 16.07 | 0.72 | 0.88 | 130.5 |
| 5 | TypeScript | /hello | 45 | 40.72 | 1.80 | 2.13 | 136 |
| 6 | TypeScript | /post/… | 44 | 42.10 | 42.86 | 98.93 | 285.8 |
| 6 | Artery | /post/… | 14 | 16.52 | 12.57 | 87.56 | 233.5 |
| 7 | Artery | /hello | 24 | 16.36 | 1.44 | 1.61 | 204.1 |
| 7 | TypeScript | /hello | 68 | 67.64 | 2.20 | 2.43 | 290.7 |
| 8 | TypeScript | /post/… | 40 | 73.54 | 39.22 | 100.93 | 469.9 |
| 8 | Artery | /post/… | 9 | 15.11 | 12.44 | 84.09 | 213.2 |
| 9 | Artery | /hello | 12 | 21.17 | 1.77 | 2.14 | 196.9 |
| 9 | TypeScript | /hello | 33 | 41.57 | 3.26 | 3.58 | 164.6 |
| 10 | TypeScript | /post/… | 32 | 40.04 | 31.62 | 97.55 | 241.5 |
| 10 | Artery | /post/… | 16 | 15.98 | 12.77 | 79.56 | 305.9 |
