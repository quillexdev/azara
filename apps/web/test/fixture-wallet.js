// Only for checks on the workbench: a wallet that says yes to everything. Nothing bundles or deploys it.
//
// Runs in the page before anything else (shots.mjs --init) and announces itself as EIP-6963 asks.
// It hands every request to the RPC of the fixture. Entries in `localStorage` change what it does:
//   fixtureAccount  the address it has, instead of the usual visitor's
//   fixtureChain    puts it on another network
//   fixtureDecline  refuses whatever needs a confirmation
//   fixtureWait     answers no request that needs a confirmation while this is there
//   fixtureDelay    the milliseconds until its transactions are mined
(() => {
  const RPC = `http://localhost:${window.FIXTURE_PORT ?? 4010}/rpc`;
  const ACCOUNT = localStorage.getItem("fixtureAccount") ?? "0x52fa8a7bd1c4e0f1a2b3c4d5e6f708192a3b91c4";
  const listeners = {};
  const emit = (event, value) => (listeners[event] ?? []).forEach((listener) => listener(value));
  const chain = () => localStorage.getItem("fixtureChain") ?? "0xb626";
  const NEEDS_YES = ["eth_requestAccounts", "eth_sendTransaction", "eth_signTypedData_v4", "wallet_switchEthereumChain"];

  const provider = {
    on: (event, listener) => (listeners[event] ??= []).push(listener),
    removeListener: (event, listener) => (listeners[event] = (listeners[event] ?? []).filter((item) => item !== listener)),
    async request({ method, params }) {
      while (NEEDS_YES.includes(method) && localStorage.getItem("fixtureWait") !== null) await new Promise((done) => setTimeout(done, 100));
      if (NEEDS_YES.includes(method) && localStorage.getItem("fixtureDecline") !== null) {
        throw Object.assign(new Error("declined"), { code: 4001 });
      }
      if (method === "eth_accounts" || method === "eth_requestAccounts") return [ACCOUNT];
      if (method === "eth_chainId") return chain();
      if (method === "eth_signTypedData_v4") return `0x${"5a".repeat(65)}`;
      if (method === "wallet_switchEthereumChain") {
        localStorage.setItem("fixtureChain", params[0].chainId);
        emit("chainChanged", params[0].chainId);
        return null;
      }
      const delay = Number(localStorage.getItem("fixtureDelay") ?? 0);
      const response = await fetch(RPC, {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params, delay }),
      });
      const { result, error } = await response.json();
      if (error) throw Object.assign(new Error(error.message), error);
      return result;
    },
  };
  const icon = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 28 28'%3E%3Ccircle cx='14' cy='14' r='14' fill='%234c6157'/%3E%3C/svg%3E";
  const info = { uuid: "350670db-19fa-4704-a166-e52e178b59d2", name: "Fixture Wallet", icon, rdns: "example.fixture" };
  const announce = () => window.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info, provider }) }));
  window.addEventListener("eip6963:requestProvider", announce);
  announce();
})();
