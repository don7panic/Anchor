// @vitest-environment happy-dom
import type { EvidenceRecord, ReportBundle } from "@anchor/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildOfflineReportHtml,
  buildReportMarkdown,
  downloadTextFile,
  escapeHtml,
  sanitizeUrl,
  triggerPrintPdf,
} from "../src/utils/export-report.js";

function makeEvidence(overrides: Partial<EvidenceRecord>): EvidenceRecord {
  return {
    evidenceId: "ev_11111111",
    sessionId: "sess_export_1",
    kind: "data",
    source: "SEC EDGAR",
    title: "AAPL 10-K FY2025",
    url: "https://www.sec.gov/Archives/edgar/data/320193/aapl-10k.htm",
    asOf: "2026-12-19T09:00:00Z",
    summary: "Annual revenue $400B",
    rawPayload: { revenue: 400_000_000_000 },
    contentHash: "hash_1111",
    createdAt: "2026-12-19T09:00:00Z",
    ...overrides,
  };
}

describe("export-report utilities", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("sanitizeUrl strictly allows only http: and https: protocols", () => {
    expect(sanitizeUrl("https://www.sec.gov/Archives/edgar/10k")).toBe(
      "https://www.sec.gov/Archives/edgar/10k",
    );
    expect(sanitizeUrl("http://example.com/report")).toBe("http://example.com/report");

    expect(sanitizeUrl("javascript:alert(1)")).toBeNull();
    expect(sanitizeUrl("JAVASCRIPT:alert(1)")).toBeNull();
    expect(sanitizeUrl("  javascript:alert(1)  ")).toBeNull();
    expect(sanitizeUrl("java\tscript:alert(1)")).toBeNull();
    expect(sanitizeUrl("data:text/html,<script>alert(1)</script>")).toBeNull();
    expect(sanitizeUrl("vbscript:msgbox(1)")).toBeNull();
    expect(sanitizeUrl("file:///etc/passwd")).toBeNull();
    expect(sanitizeUrl("/relative/path")).toBeNull();
    expect(sanitizeUrl("")).toBeNull();
    expect(sanitizeUrl(null)).toBeNull();
    expect(sanitizeUrl(undefined)).toBeNull();
  });

  it("escapeHtml escapes HTML meta-characters", () => {
    expect(escapeHtml(`<a href="x" title='y'>&</a>`)).toBe(
      "&lt;a href=&quot;x&quot; title=&#39;y&#39;&gt;&amp;&lt;/a&gt;",
    );
  });

  it("TC-WEB-03: builds self-contained offline HTML and numbered Markdown without 127.0.0.1 or CDN dependencies", () => {
    const ev1 = makeEvidence({
      evidenceId: "ev_11111111",
      source: "SEC EDGAR",
      title: "Apple FY2025 10-K",
      asOf: "2026-12-19T08:30:00Z",
    });
    const ev2 = makeEvidence({
      evidenceId: "ev_22222222",
      kind: "compute",
      source: "Anchor Quant Engine",
      title: "DCF Valuation",
      url: null,
      asOf: "2026-12-19T08:35:00Z",
      summary: "Intrinsic value $240/share",
    });
    const evUnused = makeEvidence({
      evidenceId: "ev_33333333",
      source: "Yahoo Finance",
      title: "Peer Multiples",
      url: "https://finance.yahoo.com/quote/MSFT",
      asOf: "2026-12-19T08:40:00Z",
      summary: "Peer P/E comparison",
    });

    const bundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_export_1",
      title: "AAPL Fundamental Report",
      markdown:
        "## Executive Summary\n\nRevenue reached record levels [ev_11111111], supporting DCF valuation [ev_22222222].",
      frozenEvidence: [ev1, ev2, evUnused],
      audit: {
        validCitations: ["ev_11111111", "ev_22222222"],
        missingCitations: [],
        unusedEvidenceIds: ["ev_33333333"],
      },
      generatedAt: "2026-12-19T09:00:00Z",
    };

    const html = buildOfflineReportHtml(bundle, {
      title: "AAPL Fundamental Report",
      ticker: "AAPL",
      agentId: "agy",
      generatedAt: "2026-12-19T09:00:00Z",
    });

    expect(html).toContain("<style>");
    expect(html).toContain("@media print");
    expect(html).toContain("Revenue reached record levels [1], supporting DCF valuation [2].");
    expect(html).toContain("Apple FY2025 10-K");
    expect(html).toContain("2026-12-19T08:30:00Z");
    expect(html).toContain("2026-12-19T09:00:00Z");
    expect(html).toContain("ev_33333333");
    expect(html).not.toContain("127.0.0.1");
    expect(html).not.toContain("localhost");
    expect(html).not.toMatch(/<link\b/i);
    expect(html).not.toMatch(/<script\b/i);

    const md = buildReportMarkdown(bundle, { ticker: "AAPL" });
    expect(md).toContain("Revenue reached record levels [1], supporting DCF valuation [2].");
    expect(md).toContain("## References");
    expect(md).toContain("[1] Apple FY2025 10-K (SEC EDGAR, as of 2026-12-19T08:30:00Z)");
    expect(md).toContain("[2] DCF Valuation (Anchor Quant Engine, as of 2026-12-19T08:35:00Z)");
    expect(md).toContain("[ev_33333333] Peer Multiples");
  });

  it("TC-SEC-06: strips XSS payloads from Markdown and frozenEvidence metadata and blocks javascript: URLs", () => {
    const evilEv = makeEvidence({
      evidenceId: "ev_aaaaaaaa",
      title: "<svg onload=alert(4)>Malicious Title",
      summary: "<iframe src=evil></iframe>Clean summary",
      source: 'SEC <script>alert("x")</script> EDGAR',
      url: "javascript:alert(5)",
    });
    const safeEv = makeEvidence({
      evidenceId: "ev_bbbbbbbb",
      title: "Valid SEC Filing",
      summary: "Legitimate filing summary",
      url: "https://www.sec.gov/Archives/edgar/data/320193/000032019325000001/aapl-10k.htm",
    });

    const bundle: ReportBundle = {
      schemaVersion: 1,
      sessionId: "sess_sec_06",
      title: "Security Audit Report",
      markdown: [
        "Report text [ev_aaaaaaaa] and [ev_bbbbbbbb].",
        "<script>alert(1)</script>",
        "<img src=x onerror=alert(2)>",
        "[点击](javascript:alert(3))",
      ].join("\n\n"),
      frozenEvidence: [evilEv, safeEv],
      audit: {
        validCitations: ["ev_aaaaaaaa", "ev_bbbbbbbb"],
        missingCitations: [],
        unusedEvidenceIds: [],
      },
      generatedAt: "2026-12-19T09:10:00Z",
    };

    const html = buildOfflineReportHtml(bundle);
    const lowerHtml = html.toLowerCase();

    expect(lowerHtml).not.toContain("<script");
    expect(lowerHtml).not.toContain("onerror=");
    expect(lowerHtml).not.toContain("onload=");
    expect(lowerHtml).not.toContain("<iframe");
    expect(lowerHtml).not.toContain("javascript:");
    expect(lowerHtml).not.toContain("127.0.0.1");
    expect(lowerHtml).not.toContain("localhost");

    // Malicious link in markdown is downgraded to non-clickable text without href
    expect(html).toContain("<a>点击</a>");
    // Malicious evidence URL is omitted; safe HTTPS evidence URL keeps rel="noopener noreferrer"
    expect(html).toContain("URL omitted (unsafe protocol)");
    expect(html).toContain(
      'href="https://www.sec.gov/Archives/edgar/data/320193/000032019325000001/aapl-10k.htm"',
    );
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("TC-SEC-06: also sanitizes uncited frozenEvidence items in exported HTML", () => {
    const evilUncited = makeEvidence({
      evidenceId: "ev_cccccccc",
      title: "<svg onload=alert(4)>",
      summary: "<iframe src=evil>",
      url: "javascript:alert(5)",
    });
    const safeUncited = makeEvidence({
      evidenceId: "ev_dddddddd",
      url: "https://www.sec.gov/Archives/edgar/valid",
    });

    const bundle: ReportBundle = {
      schemaVersion: 1,
      markdown: "Summary without direct citations.",
      frozenEvidence: [evilUncited, safeUncited],
      audit: {
        validCitations: [],
        missingCitations: [],
        unusedEvidenceIds: ["ev_cccccccc", "ev_dddddddd"],
      },
    };

    const html = buildOfflineReportHtml(bundle);
    const lowerHtml = html.toLowerCase();

    expect(lowerHtml).not.toContain("<script");
    expect(lowerHtml).not.toContain("onerror=");
    expect(lowerHtml).not.toContain("onload=");
    expect(lowerHtml).not.toContain("<iframe");
    expect(lowerHtml).not.toContain("javascript:");
    expect(html).toContain('href="https://www.sec.gov/Archives/edgar/valid"');
    expect(html).toContain('rel="noopener noreferrer"');
  });

  it("downloadTextFile and triggerPrintPdf invoke browser APIs cleanly", () => {
    const createObjectURL = vi.fn(() => "blob:anchor-test");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", {
      ...URL,
      createObjectURL,
      revokeObjectURL,
    });
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});

    downloadTextFile("report.html", "<html></html>", "text/html;charset=utf-8");
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:anchor-test");

    triggerPrintPdf();
    expect(printSpy).toHaveBeenCalledTimes(1);
  });
});
