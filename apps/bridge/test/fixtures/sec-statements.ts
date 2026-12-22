import type { FetchLike } from "../../src/mcp/providers/sec-edgar.js";

export const SEC_TEST_UA = "AnchorFixture fixture@example.com";
export const cik = "0000320193";
const revenue = "RevenueFromContractWithCustomerExcludingAssessedTax";
type Filing = { accn: string; form: string; fy: number; fp: string; filed: string; end: string };
type Fact = {
  accn: string;
  form: string;
  fy: number;
  fp: string;
  filed: string;
  end: string;
  start?: string;
  val: number;
};
export function secFixture() {
  const filings: Filing[] = [];
  const taxonomy: Record<string, { units: Record<string, Fact[]> } | undefined> = {};
  function filing(
    fy: number,
    fp: string,
    end: string,
    filed: string,
    form = fp === "FY" ? "10-K" : "10-Q",
  ) {
    const accn = `${cik}-${filed.slice(2, 4)}-${String(filings.length + 1).padStart(6, "0")}`;
    const info = { accn, form, fy, fp, filed, end };
    filings.push(info);
    return info;
  }
  function fact(
    tag: string,
    info: Filing,
    val: number,
    start?: string,
    unit = "USD",
    end = info.end,
  ) {
    taxonomy[tag] ??= { units: {} };
    const concept = taxonomy[tag];
    concept.units[unit] ??= [];
    concept.units[unit].push({
      ...info,
      val,
      end,
      ...(start === undefined ? {} : { start }),
    });
  }
  // Oct–Sep issuer with a 53 week fiscal year ending 2024-09-28.
  const prior = filing(2023, "FY", "2023-09-23", "2023-11-01");
  fact(revenue, prior, 300, "2022-09-25");
  fact("NetCashProvidedByUsedInOperatingActivities", prior, 90, "2022-09-25");
  const q1 = filing(2024, "Q1", "2023-12-30", "2024-02-01");
  const q2 = filing(2024, "Q2", "2024-03-30", "2024-05-01");
  const q3 = filing(2024, "Q3", "2024-06-29", "2024-08-01");
  const fy = filing(2024, "FY", "2024-09-28", "2024-11-01");
  const next = filing(2025, "Q1", "2024-12-28", "2025-02-01");
  const start = "2023-09-24";
  for (const [index, f] of [q1, q2, q3, fy].entries()) {
    fact(revenue, f, 100 * (index + 1), start);
    fact("NetCashProvidedByUsedInOperatingActivities", f, 25 * (index + 1), start);
    fact("PaymentsToAcquirePropertyPlantAndEquipment", f, 5 * (index + 1), start);
    fact("EarningsPerShareDiluted", f, 1 * (index + 1), start, "USD/shares");
    fact("WeightedAverageNumberOfDilutedSharesOutstanding", f, 20, start, "shares");
    fact("Assets", f, 250 + index);
  }
  fact(revenue, q2, 100, "2023-12-31");
  fact("EarningsPerShareDiluted", q2, 1.2, "2023-12-31", "USD/shares");
  fact(revenue, next, 110, "2024-09-29");
  fact("NetCashProvidedByUsedInOperatingActivities", next, 30, "2024-09-29");
  // Comparative facts have FY2025 Q1 filing labels but observations in FY2024 Q1.
  fact(revenue, next, 103, start, "USD", q1.end);
  fact("NetCashProvidedByUsedInOperatingActivities", next, 25, start, "USD", q1.end);
  fact("CapitalExpendituresIncurredButNotYetPaid", fy, 99, start);
  fact("DebtCurrent", fy, 15);
  fact("LongTermDebtNoncurrent", fy, 40);
  fact("FinanceLeaseLiabilityNoncurrent", fy, 5);
  fact("LongTermDebtAndCapitalLeaseObligations", fy, 45);
  fact("LongTermDebtAndCapitalLeaseObligationsCurrent", fy, 10);
  fact("ShortTermBorrowings", fy, 5);
  fact("ShortTermBankLoansAndNotesPayable", fy, 0);
  fact("ShortTermNonBankLoansAndNotesPayable", fy, 5);
  fact("LongTermDebtAndCapitalLeaseObligationsIncludingCurrentMaturities", fy, 55);
  fact("LongTermDebtCurrent", fy, 8);
  fact("FinanceLeaseLiabilityCurrent", fy, 2);
  fact("CashAndCashEquivalentsAtCarryingValue", fy, 20);
  fact("OperatingLeaseLiabilityCurrent", fy, 9);
  fact("LongTermDebt", fy, 48);
  const companyFacts = { cik: 320193, facts: { "us-gaap": taxonomy }, entityName: "Fixture Inc." };
  const fetchImpl: FetchLike = async (input) => {
    const url = String(input);
    if (url.endsWith("company_tickers.json"))
      return Response.json({ 0: { cik_str: 320193, ticker: "AAPL", title: "Fixture Inc." } });
    if (url.includes("companyfacts/")) return Response.json(companyFacts);
    if (url.includes("submissions/"))
      return Response.json({
        cik,
        filings: {
          recent: {
            accessionNumber: filings.map((f) => f.accn),
            form: filings.map((f) => f.form),
            filingDate: filings.map((f) => f.filed),
            reportDate: filings.map((f) => f.end),
          },
        },
      });
    return new Response(null, { status: 404 });
  };
  return {
    filing,
    fact,
    filings,
    taxonomy,
    companyFacts,
    fetchImpl,
    prior,
    q1,
    q2,
    q3,
    fy,
    next,
    start,
  };
}
