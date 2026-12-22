// Every payout of an epoch as a file. It goes through line by line, because an epoch can have
// 100,000 of them.
import { toCsv } from "@/components/epoch/csv.ts";
import { readAddress } from "@/lib/address.ts";
import { api } from "@/lib/api.ts";
import { ApiError, explainError } from "@/lib/errors.ts";
import { readEpochId } from "@/lib/recompute/target.ts";

type Context = { params: Promise<{ address: string; id: string }> };

export async function GET(request: Request, { params }: Context): Promise<Response> {
  const given = await params;
  const [{ address }, id] = [readAddress(given.address), readEpochId(given.id)];
  if (address === null || id === null) return refuse(new ApiError("EPOCH_NOT_FOUND", "no such epoch"));
  try {
    const { dataHash, asset, ledgerBytes } = await api.epoch(address, id, { revalidate: 10 });
    if (ledgerBytes === null) throw new ApiError("LEDGER_NOT_FOUND", "no ledger, no payouts");
    const text = await openResult(api.resultUrl(dataHash), request.signal);
    return new Response(text.pipeThrough(toCsv(asset.decimals)).pipeThrough(new TextEncoderStream()), {
      headers: {
        "content-type": "text/csv; charset=utf-8",
        "content-disposition": `attachment; filename="azara-${address.slice(0, 10)}-epoch-${id}.csv"`,
        "cache-control": "public, max-age=60",
      },
    });
  } catch (error) {
    return refuse(error);
  }
}

/** Without the key of this server, so that nobody can use up its allowance by asking for large files. */
async function openResult(url: string, signal: AbortSignal): Promise<ReadableStream<string>> {
  const response = await fetch(url, { signal, cache: "no-store" }).catch((error: unknown) => {
    throw new ApiError("UNREACHABLE", `no answer from ${url}`, {}, { cause: error });
  });
  if (!response.ok || response.body === null) throw new ApiError("UNREACHABLE", `${url} answered ${response.status}`);
  return response.body.pipeThrough(new TextDecoderStream());
}

function refuse(error: unknown): Response {
  if (!(error instanceof ApiError)) throw error;
  const isMissing = error.code === "EPOCH_NOT_FOUND" || error.code === "DISTRIBUTOR_NOT_FOUND" || error.code === "LEDGER_NOT_FOUND";
  if (!isMissing) console.error("a table of payouts could not be made:", error);
  return new Response(`${explainError(error).text}\n`, {
    status: isMissing ? 404 : 503,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
