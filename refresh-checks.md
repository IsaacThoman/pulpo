# Parallel generation and branch refresh audit

An iPhone 17 Pro on iOS 26.5 and iPhone 18 Pro Max on iOS 27.2 used the same local account. An iPad with the original refresh logic remained connected in a different chat throughout. These are totals for the three clients and the local driver. The network observer used the same API origin for each pass.

The primary comparison uses main at `5dc39927d` and the independent refresh patch at `a45426ad3`. A repeat compares unchanged refresh code on the keyboard branch and the first working copy of this patch. All generation used the same deterministic local provider.

Each row summarizes one method and route. Times are milliseconds from the first request observed in the capture window. Identifiers, device details, request bodies, query strings and authentication were excluded. A 304 still counts as a request.

## Six version changes

The driver alternated between versions of the second prompt with 2 and 40 turns in the full active path, 1.66 seconds apart. The two phones kept that chat open. The six POSTs are included. Login was outside the capture window.

### Main · 72 requests

| Method | Route | Count | HTTP statuses | Start times in ms |
| --- | --- | ---: | --- | --- |
| GET | `/api/chats` | 18 | 18 × 200 | 31, 31, 46, 1711, 1714, 1719, 3378, 3383, 3384, 5069, 5071, 5072, 6748, 6748, 6752, 8416, 8417, 8418 |
| GET | `/api/chats/deleted` | 18 | 18 × 200 | 34, 35, 50, 1712, 1714, 1719, 3380, 3383, 3384, 5069, 5071, 5072, 6748, 6749, 6752, 8416, 8417, 8418 |
| GET | `/api/chats/{chat}` | 12 | 12 × 200 | 35, 50, 1714, 1719, 3380, 3384, 5072, 5072, 6748, 6749, 8417, 8418 |
| GET | `/api/shelved-drafts` | 18 | 18 × 200 | 13, 13, 14, 1690, 1691, 1691, 3361, 3362, 3362, 5041, 5042, 5043, 6723, 6723, 6724, 8394, 8395, 8395 |
| POST | `/api/messages/{id}/activate` | 6 | 6 × 200 | 0, 1671, 3350, 5023, 6703, 8384 |

### Patched · 60 requests

| Method | Route | Count | HTTP statuses | Start times in ms |
| --- | --- | ---: | --- | --- |
| GET | `/api/chats` | 18 | 18 × 200 | 24, 45, 54, 1700, 1712, 1712, 3378, 3393, 3393, 5058, 5059, 5059, 6735, 6743, 6745, 8412, 8412, 8413 |
| GET | `/api/chats/deleted` | 18 | 18 × 200 | 26, 50, 55, 1701, 1712, 1712, 3378, 3393, 3394, 5058, 5059, 5059, 6735, 6743, 6745, 8412, 8413, 8413 |
| GET | `/api/chats/{chat}` | 12 | 12 × 200 | 51, 56, 1712, 1712, 3393, 3394, 5059, 5060, 6743, 6745, 8413, 8413 |
| GET | `/api/shelved-drafts` | 6 | 6 × 200 | 12, 1680, 3360, 5032, 6712, 8383 |
| POST | `/api/messages/{id}/activate` | 6 | 6 × 200 | 0, 1670, 3343, 5022, 6695, 8373 |

### Repeated baseline · 72 requests

| Method | Route | Count | HTTP statuses | Start times in ms |
| --- | --- | ---: | --- | --- |
| GET | `/api/chats` | 18 | 18 × 200 | 30, 30, 35, 1711, 1713, 1714, 3389, 3390, 3390, 5056, 5057, 5058, 6736, 6741, 6741, 8410, 8415, 8415 |
| GET | `/api/chats/deleted` | 18 | 18 × 200 | 31, 32, 39, 1711, 1713, 1714, 3390, 3391, 3391, 5057, 5057, 5059, 6736, 6741, 6741, 8411, 8415, 8416 |
| GET | `/api/chats/{chat}` | 12 | 12 × 200 | 33, 39, 1713, 1714, 3391, 3391, 5057, 5059, 6741, 6741, 8416, 8416 |
| GET | `/api/shelved-drafts` | 18 | 18 × 200 | 10, 11, 11, 1690, 1690, 1690, 3365, 3365, 3365, 5035, 5035, 5036, 6714, 6715, 6716, 8391, 8391, 8391 |
| POST | `/api/messages/{id}/activate` | 6 | 6 × 200 | 0, 1670, 3351, 5025, 6699, 8376 |

### Repeated patch · 60 requests

| Method | Route | Count | HTTP statuses | Start times in ms |
| --- | --- | ---: | --- | --- |
| GET | `/api/chats` | 18 | 18 × 200 | 34, 39, 43, 1714, 1716, 1717, 3372, 3384, 3384, 5059, 5068, 5068, 6734, 6737, 6738, 8417, 8420, 8420 |
| GET | `/api/chats/deleted` | 18 | 18 × 200 | 36, 41, 43, 1714, 1716, 1717, 3372, 3384, 3385, 5060, 5068, 5068, 6734, 6737, 6738, 8417, 8420, 8420 |
| GET | `/api/chats/{chat}` | 12 | 12 × 200 | 41, 43, 1716, 1717, 3384, 3385, 5068, 5068, 6734, 6738, 8420, 8420 |
| GET | `/api/shelved-drafts` | 6 | 6 × 200 | 11, 1682, 3355, 5037, 6714, 8394 |
| POST | `/api/messages/{id}/activate` | 6 | 6 × 200 | 0, 1671, 3345, 5019, 6700, 8378 |

## Four simultaneous responses

One chat had an initial response and three regenerations streaming together. After both phones opened the same active version, the local provider released all four in one operation. The window ends 1.85 seconds later, before checking the saved responses over HTTP or tapping through versions on the phones. These are reads during completion only.

### Main · 18 requests

| Method | Route | Count | HTTP statuses | Start times in ms |
| --- | --- | ---: | --- | --- |
| GET | `/api/chats` | 12 | 6 × 200, 6 × 304 | 0, 3, 38, 52, 58, 69, 70, 75, 86, 87, 91, 91 |
| GET | `/api/chats/{chat}` | 6 | 6 × 200 | 38, 51, 57, 70, 75, 86 |

### Patched · 8 requests

| Method | Route | Count | HTTP statuses | Start times in ms |
| --- | --- | ---: | --- | --- |
| GET | `/api/chats` | 6 | 6 × 200 | 0, 2, 3, 4, 65, 82 |
| GET | `/api/chats/{chat}` | 2 | 2 × 200 | 66, 83 |

### Repeated baseline · 18 requests

| Method | Route | Count | HTTP statuses | Start times in ms |
| --- | --- | ---: | --- | --- |
| GET | `/api/chats` | 12 | 6 × 200, 6 × 304 | 0, 1, 8, 10, 35, 38, 51, 62, 63, 72, 77, 82 |
| GET | `/api/chats/{chat}` | 6 | 6 × 200 | 33, 36, 50, 63, 72, 81 |

### Repeated patch · 8 requests

| Method | Route | Count | HTTP statuses | Start times in ms |
| --- | --- | ---: | --- | --- |
| GET | `/api/chats` | 6 | 5 × 200, 1 × 304 | 0, 5, 6, 18, 50, 56 |
| GET | `/api/chats/{chat}` | 2 | 2 × 200 | 53, 59 |
