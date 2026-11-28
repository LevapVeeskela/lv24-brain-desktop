import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { MarkdownBody } from "./MarkdownBody";

describe("MarkdownBody", () => {
  it("renders headings, lists, code and paragraphs", () => {
    const html = renderToStaticMarkup(<MarkdownBody body={"# Title\n\n- one\n- two\n\n```\ncode\n```\n\ntext"} />);
    expect(html).toContain("<h3>Title</h3>");
    expect(html).toContain("<li>one</li>");
    expect(html).toContain("<code>code</code>");
    expect(html).toContain("<p>text</p>");
  });

  it("escapes HTML: bodies never inject markup", () => {
    const html = renderToStaticMarkup(<MarkdownBody body={'<img src=x onerror="alert(1)"><script>x</script>'} />);
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
  });
});
