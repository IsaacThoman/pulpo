# What the server actually stored

Both iPhones opened the same chat on a local Pulpo instance. The local provider returned the mobile suite’s PARITY RICH fixture. Every result below was read back from chat detail after the last Cancel, with newlines and spaces included. The version numbers match the screenshots. All data here is synthetic.

| Version | iOS | Change | Characters | Lines | Verified contents |
| --- | --- | --- | ---: | ---: | --- |
| 1 | Both | Fixture | 326 | 22 | Original response unchanged |
| 2 | 27.2 | main · append ` Updated.` to v1 | 335 | 1 | All 21 LF characters replaced with spaces before the suffix |
| 3 | 27.2 | PR · append ` Updated.` to v1 | 335 | 22 | Original v1 + suffix, exactly |
| 4 | 26.5 | PR · retry after HTTP 422 while v3 becomes active | 348 | 22 | Original v1 + ` Keep this correction.`, exactly |
| 5 | 26.5 | PR · press Return and add a sentence to v4 | 374 | 23 | Original v4 + LF + `This line stays separate.`, exactly |

## Reproduction

1. On main (`5dc39927d`), hold the title of v1 and choose **Edit response**. On iOS 26.5 the field reads as one line of 326 characters. Append ` Keep this correction.`. Make the next PATCH return 422. After dismissing the error and reopening the editor, the 348 characters have reverted to 326. On iOS 27.2, append ` Updated.` and accept the edit. The API stores one line as v2.
2. On this change (`18987a320`), open v1 on both phones. Type ` Updated.` on iOS 27.2 and leave the editor open. Type ` Keep this correction.` on 26.5 and save. The proxy delays the 422 by 3.22 seconds. Dismiss the alert. All 348 characters and 22 lines remain editable.
3. Save from iOS 27.2, then check the still-open editor on 26.5 and retry without retyping anything. Two HTTP 201 responses yield two independent versions (v3, v4). Compare the response strings directly, including all whitespace. Equal character counts alone would miss the original failure.
4. Open v4 on iOS 26.5. Press Return, type `This line stays separate.`, save, and confirm the extra line in v5.
5. On iOS 27.2, type `Check my unsent draft` in the composer, open v5 in the response editor, add ` Ignore this change.` and cancel. The composer still has the 21-character draft. No new edit request appears at the proxy. There are still five versions.

## Request timeline

UTC on January 1, 2027. Times are when the local proxy received the PATCH. A 422 is injected before dispatch to Pulpo. Successful writes go to the real local API and database. A development layout check with another injected 422 created no version.

| Time | Run | Result |
| --- | --- | --- |
| 03:31:50.618 | Main, iOS 26.5 | 422, draft lost |
| 03:32:24.341 | Main, iOS 27.2 | 201, v2 |
| 03:35:34.906 | Layout check | 422 |
| 03:38:26.203 | PR, iOS 26.5 | 422, draft kept |
| 03:38:47.913 | PR, iOS 27.2 | 201, v3 |
| 03:39:03.212 | PR, iOS 26.5 retry | 201, v4 |
| 03:42:50.781 | PR, iOS 26.5 Return | 201, v5 |

## Raw Markdown read back from the API

Each block shows the stored string without an additional trailing newline. The SHA-256 digests cover just the UTF-8 response text.

### Version 1

`a28a3cdd9e202ca8ecf42456e29aac7f547a6d12e79fe18e9f641434d2d8169a`

~~~~text
# Rich response

This is **bold**, *italic*, and `inline code`.

- First item
- Second item

| Platform | Result |
| --- | --- |
| Android | Ready |
| iOS | Ready |

```js
const parity = true;
console.log(parity);
```

[Open example](https://example.com)

> A quoted paragraph.

Final paragraph after the table and code block.
~~~~

### Version 2

`12847b1bdf65aa69c8cbad84a09377bc756a8448b98a2a0ae2c0d7d89ec0d725`

~~~~text
# Rich response  This is **bold**, *italic*, and `inline code`.  - First item - Second item  | Platform | Result | | --- | --- | | Android | Ready | | iOS | Ready |  ```js const parity = true; console.log(parity); ```  [Open example](https://example.com)  > A quoted paragraph.  Final paragraph after the table and code block. Updated.
~~~~

### Version 3

`09ca8767d767c7976f0711145cb3ca92bbbfb34166d331ac342f11e5dedbc6f2`

~~~~text
# Rich response

This is **bold**, *italic*, and `inline code`.

- First item
- Second item

| Platform | Result |
| --- | --- |
| Android | Ready |
| iOS | Ready |

```js
const parity = true;
console.log(parity);
```

[Open example](https://example.com)

> A quoted paragraph.

Final paragraph after the table and code block. Updated.
~~~~

### Version 4

`1da7163ccb8483673d307fcf79dde8829411f5d7ec212d47516195a44b23c8d8`

~~~~text
# Rich response

This is **bold**, *italic*, and `inline code`.

- First item
- Second item

| Platform | Result |
| --- | --- |
| Android | Ready |
| iOS | Ready |

```js
const parity = true;
console.log(parity);
```

[Open example](https://example.com)

> A quoted paragraph.

Final paragraph after the table and code block. Keep this correction.
~~~~

### Version 5

`357b0aaeabd84227ba4a8f5f48abcb65a6546bfea7a3a290247e05b62cb3d135`

~~~~text
# Rich response

This is **bold**, *italic*, and `inline code`.

- First item
- Second item

| Platform | Result |
| --- | --- |
| Android | Ready |
| iOS | Ready |

```js
const parity = true;
console.log(parity);
```

[Open example](https://example.com)

> A quoted paragraph.

Final paragraph after the table and code block. Keep this correction.
This line stays separate.
~~~~
