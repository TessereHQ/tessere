/**
 * GraphiQL's page, which a GraphQL listener with `graphiql` gives a browser
 * that opens its path. It is GraphiQL's example for a CDN,
 * `examples/graphiql-cdn/index.html` of https://github.com/graphql/graphiql
 * (Copyright (c) 2025 GraphQL Contributors, MIT license), with the versions
 * and hashes it pins, so that the browser runs only the files they name
 * (Subresource Integrity), and the listener's own path for GraphiQL to send
 * requests to. Nothing of GraphiQL's is installed: the browser loads it
 * from esm.sh. The page keeps the example's copyright notice and carries
 * GraphiQL's licence, as the licence asks of a copy, so that this file, and
 * every page it serves, holds them.
 */

/**
 * The example's own copyright notice, and the licence it refers to, the
 * LICENSE of GraphiQL's repository.
 */
const GRAPHIQL_NOTICE = `GraphiQL's example for a CDN, examples/graphiql-cdn/index.html of
  https://github.com/graphql/graphiql, with the versions and hashes it pins,
  and the listener's own path. The example's copyright notice:

  Copyright (c) 2025 GraphQL Contributors
  All rights reserved.

  This source code is licensed under the license found in the
  LICENSE file in the root directory of this source tree.

  The LICENSE file in the root directory of https://github.com/graphql/graphiql:

  MIT License

  Copyright (c) GraphQL Contributors

  Permission is hereby granted, free of charge, to any person obtaining a copy
  of this software and associated documentation files (the "Software"), to deal
  in the Software without restriction, including without limitation the rights
  to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
  copies of the Software, and to permit persons to whom the Software is
  furnished to do so, subject to the following conditions:

  The above copyright notice and this permission notice shall be included in all
  copies or substantial portions of the Software.

  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
  IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
  FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
  AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
  LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
  OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
  SOFTWARE.`;

/** The headers of GraphiQL's page. No other page may frame it, and it is never cached. */
export const GRAPHIQL_HEADERS: Readonly<Record<string, string>> = {
  'content-type': 'text/html; charset=utf-8',
  'cache-control': 'no-store',
  'content-security-policy': "frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
};

/**
 * Whether an `Accept` header takes HTML, as a browser's does when it opens a
 * page: `text/html`, at a quality above 0.
 */
export function acceptsHtml(accept: string | undefined): boolean {
  if (accept === undefined) {
    return false;
  }
  return accept.split(',').some((range) => {
    const [type = '', ...parameters] = range.split(';').map((part) => part.trim().toLowerCase());
    if (type !== 'text/html') {
      return false;
    }
    const quality = parameters.find((parameter) => parameter.startsWith('q='));
    return quality === undefined || Number(quality.slice(2)) > 0;
  });
}

/**
 * GraphiQL's page, which sends its requests to the address it was opened
 * at, the listener's path, as the browser sees it.
 *
 * @param title The page's title, such as the listener's id, which holds no markup.
 */
export function graphiqlPage(title: string): string {
  const escaped = title.replace(/[&<>"']/g, (character) => `&#${String(character.charCodeAt(0))};`);
  return `<!doctype html>
<!--
  ${GRAPHIQL_NOTICE}
-->
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>GraphiQL: ${escaped}</title>
    <style>
      body {
        margin: 0;
      }

      #graphiql {
        height: 100dvh;
      }

      .loading {
        height: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        color-scheme: light dark;
        background: Canvas;
        color: CanvasText;
        font: 14px/1.5 system-ui, sans-serif;
      }
    </style>
    <link
      rel="stylesheet"
      href="https://esm.sh/graphiql@6.0.1/dist/style.css"
      integrity="sha384-kZw6gcc6QxUhS9natgW63nMJYA/u+v0MRKt8dCsiLcdw89v6rt7aeCf1IYtVpHJf"
      crossorigin="anonymous"
    />
    <script type="importmap">
      {
        "imports": {
          "react": "https://esm.sh/react@19.3.1",
          "react/": "https://esm.sh/react@19.3.1/",
          "react-dom": "https://esm.sh/react-dom@19.3.1",
          "react-dom/": "https://esm.sh/react-dom@19.3.1/",
          "graphiql": "https://esm.sh/graphiql@6.0.1?standalone&external=react,react-dom,@graphiql/react,graphql",
          "graphiql/": "https://esm.sh/graphiql@6.0.1/",
          "graphiql/setup-workers/esm.sh": "https://esm.sh/graphiql@6.0.1/setup-workers/esm.sh?deps=@graphiql/react@1.0.2",
          "@graphiql/react": "https://esm.sh/@graphiql/react@1.0.2?standalone&external=react,react-dom,graphql,@graphiql/toolkit,@emotion/is-prop-valid",
          "@graphiql/toolkit": "https://esm.sh/@graphiql/toolkit@1.0.1?standalone&external=graphql",
          "graphql": "https://esm.sh/graphql@17.1.0",
          "@emotion/is-prop-valid": "data:text/javascript,"
        },
        "integrity": {
          "https://esm.sh/react@19.3.1": "sha384-ut1U+oIs0ClaOE7uF1+DZAaHVvYvEJZME3mUuqn95yVqQ70a+8u2LN2LD37JgJkO",
          "https://esm.sh/react-dom@19.3.1": "sha384-FKbbSw/nINZRM0ej/iwjfXbJeAZMJdBKqKmn/I+aIM4Io5qupmM8sZJxaJZDO0sv",
          "https://esm.sh/graphiql@6.0.1": "sha384-l5WEWNn2rXt8weGDnQhKPCwNjGcnMcKvMgAMsTyLUgOa+SW+L33iARiFkU9ANjYm",
          "https://esm.sh/graphiql@6.0.1/setup-workers/esm.sh?deps=@graphiql/react@1.0.2": "sha384-VVBbJdhuhI9iFxrgKgLiRdSgID2VrBVN/39iCObAUzIKnjAesl4iH2u4QkOM435C",
          "https://esm.sh/graphiql@6.0.1?standalone&external=react,react-dom,@graphiql/react,graphql": "sha384-QtaP5o0h9IgfUFNxM4IMKTUY13lZZMCQxQT36Urb76+Nb4zhU3hojmdMaYyELzMK",
          "https://esm.sh/@graphiql/react@1.0.2?standalone&external=react,react-dom,graphql,@graphiql/toolkit,@emotion/is-prop-valid": "sha384-l7ukmrEncCH4OVE82rB/fvROXefPrD96+msChs3WAc4GNgXTQHE2Bu7dofHoJyNE",
          "https://esm.sh/@graphiql/toolkit@1.0.1?standalone&external=graphql": "sha384-LJfJElsaFLvP+2p/Cv6GTlXk88pgwUa6vLWpPyyH1KAaiN5DqnxqSg261OtgXolz",
          "https://esm.sh/graphql@17.1.0": "sha384-hdUYl3n29QjYvHsW+Ytx5SmSpSVSoLFp2IN/zVmKJCSWHtHWJuoxez3Az1mFbBTC"
        }
      }
    </script>
    <script type="module">
      import React from 'react';
      import ReactDOM from 'react-dom/client';
      import { GraphiQL } from 'graphiql';
      import { createTransport } from '@graphiql/toolkit';
      import 'graphiql/setup-workers/esm.sh';

      // The listener's path, as the browser opened it.
      const transport = createTransport({ url: location.origin + location.pathname });

      function App() {
        return React.createElement(GraphiQL, { transport, defaultEditorToolsVisibility: true });
      }

      ReactDOM.createRoot(document.getElementById('graphiql')).render(React.createElement(App));
    </script>
  </head>
  <body>
    <div id="graphiql">
      <div class="loading" role="status">Loading GraphiQL…</div>
    </div>
  </body>
</html>
`;
}
