import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { RecordBody } from "./RecordBody";

describe("RecordBody (re-export of the shared Markdown renderer)", () => {
  it("keeps the record body markup and escaping", () => {
    const html = renderToStaticMarkup(<RecordBody body={"# Head\n\n<b>x</b>"} />);
    expect(html).toContain('class="record-body"');
    expect(html).toContain("<h3>Head</h3>");
    expect(html).toContain("&lt;b&gt;x&lt;/b&gt;");
  });
});
