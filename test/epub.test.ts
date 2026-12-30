import { describe, expect, test } from "bun:test";
import { buildEpub, epubFileName } from "../src/utils/epub";
import { crc32, createZipStore } from "../src/utils/zip";
import type { StoredArticleContent } from "../src/utils/content-store";

const text = new TextDecoder();

function unzipEntries(bytes: Uint8Array): Map<string, Uint8Array> {
  // Minimal reader for the stored (uncompressed) entries this writer emits.
  const entries = new Map<string, Uint8Array>();
  let offset = 0;
  while (offset + 4 <= bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset);
    const signature = view.getUint32(0, true);
    if (signature !== 0x04034b50) break;
    const nameLength = view.getUint16(26, true);
    const extraLength = view.getUint16(28, true);
    const compressedSize = view.getUint32(18, true);
    const name = text.decode(bytes.subarray(offset + 30, offset + 30 + nameLength));
    const dataStart = offset + 30 + nameLength + extraLength;
    entries.set(name, bytes.subarray(dataStart, dataStart + compressedSize));
    offset = dataStart + compressedSize;
  }
  return entries;
}

describe("crc32", () => {
  test("matches the standard check value", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});

describe("createZipStore", () => {
  test("writes readable stored entries", () => {
    const zip = createZipStore([
      { name: "a.txt", data: "hello" },
      { name: "dir/b.txt", data: new Uint8Array([1, 2, 3]) },
    ]);
    const entries = unzipEntries(zip);
    expect(text.decode(entries.get("a.txt"))).toBe("hello");
    expect([...entries.get("dir/b.txt")!]).toEqual([1, 2, 3]);
    // End of central directory signature is present.
    expect(zip.at(-22)).toBe(0x50);
    expect(zip.at(-21)).toBe(0x4b);
    expect(zip.at(-20)).toBe(0x05);
    expect(zip.at(-19)).toBe(0x06);
  });
});

const record = (overrides: Partial<StoredArticleContent> = {}): StoredArticleContent => ({
  url: "https://example.com/article",
  title: "A <b>Test</b> Article",
  byline: "Jane Doe",
  html: '<p onclick="x()">Body <script>alert(1)</script>text</p><img src="https://x.test/i.png" onerror="y()">',
  text: "Body text",
  lang: "en",
  capturedAt: "2026-01-02T03:04:05.000Z",
  ...overrides,
});

describe("buildEpub", () => {
  test("strips illegal XML characters from metadata without losing supplementary characters", () => {
    const title = "A\u0001\uFFFE\uFFFF\uD800 & \uDC00📚";
    const entries = unzipEntries(buildEpub(record({ title })));
    for (const file of ["chapter.xhtml", "nav.xhtml", "content.opf"]) {
      expect(text.decode(entries.get(`OEBPS/${file}`))).toContain("A &amp; 📚");
    }
  });

  test("produces the required EPUB 3 container files", () => {
    const entries = unzipEntries(buildEpub(record()));
    expect(text.decode(entries.get("mimetype")!)).toBe("application/epub+zip");
    expect(entries.has("META-INF/container.xml")).toBe(true);
    const opf = text.decode(entries.get("OEBPS/content.opf")!);
    expect(opf).toContain('version="3.0"');
    expect(opf).toContain("<dc:title>A &lt;b&gt;Test&lt;/b&gt; Article</dc:title>");
    expect(opf).toContain("<dc:creator>Jane Doe</dc:creator>");
    expect(opf).toContain("<dc:language>en</dc:language>");
    const chapter = text.decode(entries.get("OEBPS/chapter.xhtml")!);
    expect(chapter).toContain("<h1>A &lt;b&gt;Test&lt;/b&gt; Article</h1>");
    expect(chapter).toContain('class="author"');
    // Scripts and inline handlers are stripped; the remote image URL survives.
    expect(chapter).not.toContain("<script");
    expect(chapter).not.toContain("onclick");
    expect(chapter).not.toContain("onerror");
    expect(chapter).toContain('src="https://x.test/i.png"');
    expect(entries.has("OEBPS/nav.xhtml")).toBe(true);
  });

  test("falls back to url for title and en for language", () => {
    const entries = unzipEntries(buildEpub(record({ title: undefined, lang: "not a lang!!" })));
    const opf = text.decode(entries.get("OEBPS/content.opf")!);
    expect(opf).toContain("<dc:title>https://example.com/article</dc:title>");
    expect(opf).toContain("<dc:language>en</dc:language>");
  });

  test("regex fallback strips comments, control chars and unsafe URLs", () => {
    const entries = unzipEntries(
      buildEpub(
        record({
          html:
            '<p>Hi&nbsp;there<br><img src="x.png">\x0Cend</p>' +
            "<!-- a -- b -->" +
            '<a href="java\tscript:alert(1)">bad</a>' +
            '<a href="https://ok.test">good</a>',
        }),
      ),
    );
    const chapter = text.decode(entries.get("OEBPS/chapter.xhtml")!);
    expect(chapter).toContain("Hi&#160;there");
    expect(chapter).toContain("<br/>");
    expect(chapter).toContain('<img src="x.png"/>');
    expect(chapter).not.toContain("\x0C");
    expect(chapter).not.toContain("<!--");
    expect(chapter).not.toContain("javascript:");
    expect(chapter).toContain('href="#"');
    expect(chapter).toContain('href="https://ok.test"');
  });
});

describe("epubFileName", () => {
  test("sanitizes filesystem-hostile characters", () => {
    expect(epubFileName(record({ title: 'a/b\\c:d*e?f"g<h>i|j' }))).toBe(
      "a b c d e f g h i j.epub",
    );
    expect(epubFileName(record({ title: "   " }))).toBe("article.epub");
  });
});
