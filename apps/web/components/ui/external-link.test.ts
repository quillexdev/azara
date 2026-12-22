import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { ExternalLink } from "./external-link.tsx";

const render = (href: string) => renderToStaticMarkup(createElement(ExternalLink, { href, children: "Epoch data" }));

test("a website opens in a new tab, without a way back into this one", () => {
  expect(render("https://data.example/7.json")).toContain('<a class="text-link" href="https://data.example/7.json" rel="noopener noreferrer" target="_blank">');
});

test.each(["javascript:alert(document.domain)", " javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "ipfs://bafy", "//data.example", ""])(
  "%j, which a stranger may have chosen, is no link",
  (href) => {
    expect(render(href)).toBe("<span>Epoch data</span>");
  },
);
