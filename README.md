# slicc-webcomponents

![A smiling felt spider in a web hung with switches, sliders and buttons](https://raw.githubusercontent.com/ai-ecoverse/slicc-webcomponents/main/docs/hero.webp)

Shared web components for SLICC. Implementations will later move here from slicc-spectrum and SLICC's `packages/webcomponents`. The first one is `<slicc-framebuster>`.

```js
import { SliccFramebuster } from '@ai-ecoverse/slicc-webcomponents';
import '@ai-ecoverse/slicc-webcomponents/framebuster';
```

Node ≥ 24. `npm run lint` runs `slicc-lint`. `npm test` runs the integration tests in Chrome for Testing (`npx slicc-cdp install-browser` first). Releases use semantic-release on `main`.

## `<slicc-framebuster>`

`<slicc-framebuster>` shows any web page in SLICC for review, including pages that refuse framing (`X-Frame-Options`, CSP `frame-ancestors`, script frame-busters). The page can reach SLICC through one channel only: annotations the user sends. Importing the module defines the element, and it installs the message guard (see [Isolation](#isolation)), so import it before any other code that listens for `message` on SLICC's window. Importing it without a DOM (in Node, say) defines nothing.

```js
const frame = document.createElement('slicc-framebuster');
frame.host = host;
frame.setAttribute('label', 'Page under review');
frame.src = 'https://main--site--org.aem.page/';
frame.addEventListener('slicc-framebuster-annotations', (event) => show(event.detail.annotations));
frame.show(existingPins);
panel.append(frame);
```

| Attribute or property | Meaning |
|---|---|
| `src` | The page. Only `http:` and `https:` URLs without a user name or password. A page on SLICC's own origin (`location.origin`, or any of `location.ancestorOrigins`) is refused. Changing it replaces the frame. |
| `label` | The frame's accessible name (`title`). |
| `host` (property) | The [host port](#host-port) that lifts the framing headers. Set it before `src` or before connecting. Without one, the page loads unassisted, so only pages that allow framing render. |
| `frameId` (read-only) | A random id (`crypto.randomUUID()`), new for every `src`. `''` when there is no frame. |
| `frameName` (read-only) | `slicc-framebuster-<frameId>`. It is set as the iframe's `name` before its `src`, so a CDP host can find the frame. |
| `assisted` (read-only) | `true` once a host allowed the frame. |
| `dropped` | How many messages from the page were dropped. |
| `show(annotations)` | Existing pins for the page. It validates them like a batch (below) and throws a `TypeError` otherwise, then sends them into the frame. |
| `annotations` (read-only) | A copy of the pins last given to `show()`. |

The element keeps its iframe in a closed shadow root. An iframe in a shadow tree isn't in `window.frames`, so SLICC's own scripts can't index into it. The iframe always has `sandbox="allow-scripts allow-same-origin allow-forms"` and `referrerpolicy="no-referrer"`, and no `allow` attribute, so it gets no delegated permissions. None of this is configurable by the page or the hosting code. A host can only add the attributes the [host port](#host-port) lists. The page keeps its own origin and runs its scripts, because EDS pages decorate client-side and need both.

### Events

The element dispatches these events. They bubble and are not `composed`.

| Event | `detail` |
|---|---|
| `slicc-framebuster-load` | `{ id, frameName, url, origin, assisted }`, sent each time a document loads in the frame. |
| `slicc-framebuster-annotations` | `{ id, frameName, url, origin, annotations }`: a validated batch the user sent. |
| `slicc-framebuster-refused` | `{ id, frameName, url, reason }`. `reason` is `invalid-url`, `same-origin`, `host-refused` (the host rejected the frame, or resolved with a `src` the component can't use) or `same-origin-document`. |

These events are for the panel's UI. Licks don't go through the component. mcpcat runs a command for each batch the user sends (ai-ecoverse/mcpcat#876), and that command sends the lick, so a panel that also licks from `slicc-framebuster-annotations` delivers every batch twice.

### Messages

Messages are the only channel between the page and the component. They are plain `postMessage` data with `v: 1`.

| Direction | Message |
|---|---|
| Page to component, posted to `parent` | `{ type: 'slicc-framebuster:hello', v: 1 }`. The component answers with the pins. |
| Page to component, posted to `parent` | `{ type: 'slicc-framebuster:batch', v: 1, annotations }` |
| Component to page, with the target origin set to `src`'s origin | `{ type: 'slicc-framebuster:pins', v: 1, annotations }`, sent after every load, on `hello`, and on `show()` |

An annotation has the shape of mcpcat's Browser Annotation API annotations (mcpcat spec §14.1: `id`, `kind`, `url`, `title`, `target`, `metadata`, `comment`, `controls`). It has a string `id` of 1 to 64 characters, a `kind` of `element`, `page`, `text` or `virtual`, and is at most 64 KiB of JSON. A message is accepted only when all of these hold:

- `event.source` is the current frame's window, and `event.origin` is `src`'s origin;
- it carries no ports (the component closes any it gets);
- its data is plain JSON, copied into fresh objects with every key, `__proto__` included, as an own property (`null`, booleans, finite numbers, strings, arrays and plain objects, nested at most 16 deep, each object or array appearing once, with at most 200,000 values and 2,000,000 characters of strings and keys), so a structured-clone payload with shared references can't make the copy blow up. A `hello`'s other fields aren't read;
- a batch holds 1 to 200 annotations and at most 1,000,000 characters of JSON;
- the batch comes at least 500 ms after the last accepted one.

Everything else is dropped and counted in `dropped`. In the frame, a script should check `event.source === window.parent` for `pins`. The page's own scripts see that message too: the pins are the only thing from SLICC that reaches the page.

### Isolation

The framed page can't reach SLICC:

- **Navigation.** There is no `allow-top-navigation*`, so `top.location = …`, `top.location.assign()` and `parent.location = …` throw a `SecurityError`, and a script frame-buster can't move SLICC. The page still renders after it tries.
- **Popups.** There is no `allow-popups*`, so `window.open(…)` returns `null` for `_blank` and for `_top`, and nothing opens.
- **Reading.** SLICC is a cross-origin parent, so `parent.document`, `top.document`, `parent.localStorage` and every other property but the cross-origin ones throw a `SecurityError`, and `window.frameElement` is `null`. `document.referrer` is empty. `location.ancestorOrigins` still gives SLICC's origin, as Chrome always does.
- **Messages.** The module adds one capture `message` listener to `window`. A message whose `source` is a framebuster frame, or any frame nested in one at any depth, stops there with `stopImmediatePropagation()`, whether it is accepted or dropped. The guard walks a source's `parent` chain to the top; a chain longer than 1,024 frames, or one it can't walk, is stopped too. So no listener added after the module, and no bubbling listener, ever sees the page's messages. Messages from nested frames are always dropped.
- **SLICC's origin in the frame.** A page that navigates its own frame to SLICC's origin would be same-origin with SLICC, since the sandbox includes `allow-same-origin`. The component removes such a frame when it loads (`same-origin-document`), but its scripts may already have run, so the hosts below must not let a framebuster frame load SLICC's origin.

What the component can't stop, which the hosting page has to handle (ai-ecoverse/slicc-spectrum#1220):

- the page can still `postMessage` to SLICC's other frames, such as sprinkles, through `parent.frames[i]`. The sandbox stops it from navigating them, but every frame's bridge has to check `event.source`;
- a capture `message` listener added to SLICC's window before the module was imported runs before the guard.
- a frame nested inside the page that loads SLICC's origin inherits `allow-scripts allow-same-origin`, so it is same-origin with SLICC and the component never sees its `load`. SLICC's own documents should send `Content-Security-Policy: frame-ancestors 'self'`, which refuses them under the page's origin, and the hosts must never lift framing headers for SLICC's origin.

### Host port

The extension (ai-ecoverse/slicc-extension#607) and the CLI (ai-ecoverse/slicc-cli#1329) lift the framing headers. Both meet the component through the same port:

```ts
interface FramebusterHost {
  allow(request: FrameRequest): FrameAnswer | void | Promise<FrameAnswer | void>;
  release?(request: FrameRequest): unknown;
}
interface FrameAnswer {
  src?: string;
  attributes?: Record<string, string>;
}
interface FrameRequest {
  id: string;
  frameName: string;
  url: string;
  origin: string;
}
```

- The component calls `allow` before it creates the iframe, and creates it only once `allow` resolves (a value that isn't a promise counts). A rejection, or an `allow` that throws, refuses the frame (`host-refused`), and nothing loads. A host that wants mcpcat attached before the page's first script does that in `allow` too.
- What `allow` resolves with shapes the iframe. Anything but a plain object counts as `{}`.
  - `src`: the address the iframe loads, for a host whose header rule matches a marked address (the extension adds a fragment, say). It must be a string for a plain `http:` or `https:` URL, without a user name or password, on the request's `origin`. A relative value is resolved against `url`. Anything else refuses the frame (`host-refused`). Without it the iframe loads `url`. The `slicc-framebuster-load` event still reports `url`.
  - `attributes`: attributes to set on the iframe, such as `credentialless: ''`. Names are lower-cased and must be plain (`a-z`, digits and `-`); values must be strings. The component skips `sandbox`, `allow`, `allowfullscreen`, `allowpaymentrequest`, `name`, `referrerpolicy`, `src`, `srcdoc`, `style`, `title`, `data-slicc-framebuster` and every `on…` attribute, so a host can't loosen the isolation below.
- Once a host has allowed the frame, the iframe carries an empty `data-slicc-framebuster` attribute. A host that finds iframes by it (the CLI does) doesn't need the shadow root. Every attribute is set before `src`, so they exist when the first request goes out. A frame without a host, or whose host refused, doesn't carry the mark.
- `release` comes once for every `allow`, and only after that `allow` has settled, so a host never gets a `release` before the resources of its `allow` exist. It comes when `src` changes, when the element is disconnected, or when the frame is refused. Its errors are ignored.
- A host lifts the headers only for documents of `origin` in that frame, and never for SLICC's own origin. It refuses, or blocks, a framebuster frame that navigates to SLICC's origin. It grants nothing beyond being displayable: no sandbox flags, and no scripts except mcpcat's annotation scripts.

The integration tests include a reference host for each mode:

- **Extension mode** (`test/integration/extension/`). An MV3 extension that `allow` reaches through `externally_connectable`. It adds a declarativeNetRequest session rule for each frame: `modifyHeaders`, which removes `X-Frame-Options` and `Content-Security-Policy`, for `sub_frame` requests in the sender's tab only (`tabIds`), from SLICC's host (`initiatorDomains`), to the page's host (`requestDomains`), for exactly `url` (`urlFilter`). `release` removes the rule.
  - DNR can't match a frame, so a plain iframe for exactly the same URL in the same tab is unframed too while the rule exists.
  - DNR can only remove the whole CSP, which drops the page's other directives. Appending a policy can't loosen `frame-ancestors`.
- **CLI mode** (`test/integration/cli-host.mjs`). `allow` arrives through a CDP binding.
  - It runs `Fetch.enable` on SLICC's tab for `Document` responses. A paused response is changed only when the paused `frameId` belongs to an iframe element whose `name` attribute (which the page can't change) is an allowed `frameName`, and the URL is on that frame's `origin`.
  - It fulfils the response with `Fetch.getResponseBody` and `Fetch.fulfillRequest`, without `X-Frame-Options`, and with only the `frame-ancestors` directive taken out of each CSP, so the page's other directives still apply.
  - `Fetch.continueResponse` with new headers isn't enough: Chrome still refused the frame.
  - A CDP binding on SLICC's tab doesn't reach the framed page, which runs in its own process (an OOPIF) when it is cross-site. It would reach a same-site page running in SLICC's process, so a real CLI host should check where its binding calls come from.

Both reference hosts are tested with a page that sends `X-Frame-Options: DENY` and one that sends `frame-ancestors 'none'`. Both pages render in a framebuster frame. A plain iframe of either page stays refused, on the SLICC page and in another tab. Without a host, the framebuster frame stays refused too.

### Cookies and storage (measured)

This was measured in Chrome for Testing 159, with SLICC on `http://127.0.0.1` and the page on `http://localhost`, a different site. The page set five cookies as a top-level page, then loaded in a framebuster frame. The results were the same in a fresh off-the-record browser context and in the default profile with an extension loaded:

| Cookie | Sent to the frame | Visible in `document.cookie` |
|---|---|---|
| `SameSite=None; Secure` | yes | yes |
| `SameSite=None; Secure; Partitioned` | no, because it is keyed to the top-level site where it was set | no |
| `SameSite=Lax` | no | no |
| `SameSite=Strict` | no | no |
| no `SameSite` (Lax by default) | no | no |

- `localStorage` is partitioned by the top-level site: a value the page stored as a top-level page isn't there in the frame.
- So a logged-in preview renders signed in only when its session cookie is `SameSite=None; Secure`, and only while the browser allows third-party cookies.
  - Most session cookies are `Lax`, explicitly or by default, so such pages render signed out even with the headers lifted.
  - A user who blocks third-party cookies loses the `None` ones too.
- A host could lift that as well, for example by adding the browser's cookies for `origin` to the frame's requests over CDP. That is outside this component and would widen what the frame gets.
