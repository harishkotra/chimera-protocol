const REGISTRY_ADDRESS = "0xa88d549425FA457d02d5A57E618D20d30BbdDcc5";
const SOMNIA_CHAIN_ID = 50312;
const SOMNIA_RPC = "https://dream-rpc.somnia.network/";

const REGISTRY_ABI = [
  "function registerTarget(address protocol, string memory metadataURI, uint256 maxSpendPerBlock, address callback) external payable returns (uint256 index)",
  "function getTarget(address protocol) external view returns (tuple(address protocol, address owner, address callback, uint256 bounty, uint256 totalPaid, uint256 maxSpendPerBlock, uint256 spendThisBlock, uint64 registeredAtBlock, uint64 lastSpendBlock, bool active, string metadataURI))",
  "function registeredTargetCount() external view returns (uint256)"
];

let provider, signer, registry;

const stream = document.querySelector("#stream");
const connectBtn = document.getElementById("connect-btn");
const walletStatus = document.getElementById("wallet-status");
const registerForm = document.getElementById("register-form");
const registerBtn = document.getElementById("register-btn");
const formInfo = document.getElementById("form-info");
const registerResult = document.getElementById("register-result");
const resultTx = document.getElementById("result-tx");
const resultLink = document.getElementById("result-link");
const protocolAddress = document.getElementById("protocol-address");
const metadataUri = document.getElementById("metadata-uri");
const maxSpend = document.getElementById("max-spend");
const bountyAmount = document.getElementById("bounty-amount");
const callbackAddress = document.getElementById("callback-address");

const LINES = [
  "[block 405759903] starting Chimera adversarial engine",
  "[startup] target=0x9faFB5Fcf4106636309baB5Ed951Cc657a85930f vault=100.89 STT health=online",
  "[block 405759904] telemetry: Somnia Shannon latency 187ms",
  "[state] reserveA=500000000000000000000000 reserveB=500000000000000000000000",
  "[inference_input] submitted deterministic exploit-planning prompt",
  "[inference_result] no profitable exploit candidate: reserves balanced",
  "[block 405759927] telemetry: Somnia Shannon latency 203ms",
  "[state] reserveA=489450000000000000000000 reserveB=510334000000000000000000",
  "[inference_input] discovered ↗ direction: CTA→CTB preview=19722333333333333333",
  "[inference_result] ✅ exploit candidate accepted {exploitFound:true}",
  "[executor] prepared approve + unsafeSwap multicall via AgentExecutor",
  "[execution] AgentExecutor multicall submitted tx=0x097a...510a61"
];

let streamIndex = 0;

function renderStream() {
  const visible = [];
  for (let offset = 0; offset < LINES.length; offset += 1) {
    visible.push(LINES[(streamIndex + offset) % LINES.length]);
  }
  stream.textContent = visible.join("\n");
  streamIndex = (streamIndex + 1) % LINES.length;
}

renderStream();
setInterval(renderStream, 1800);

async function switchToSomnia() {
  try {
    await window.ethereum.request({
      method: "wallet_switchEthereumChain",
      params: [{ chainId: "0xC488" }]
    });
  } catch (e) {
    if (e.code === 4902) {
      await window.ethereum.request({
        method: "wallet_addEthereumChain",
        params: [{
          chainId: "0xC488",
          chainName: "Somnia Shannon Testnet",
          nativeCurrency: { name: "STT", symbol: "STT", decimals: 18 },
          rpcUrls: ["https://dream-rpc.somnia.network/"],
          blockExplorerUrls: ["https://shannon-explorer.somnia.network/"]
        }]
      });
    } else {
      throw e;
    }
  }
}

async function connectWallet() {
  if (!window.ethereum) {
    formInfo.textContent = "Please install MetaMask or another Web3 wallet.";
    return;
  }

  try {
    await switchToSomnia();
    provider = new ethers.providers.Web3Provider(window.ethereum);
    await provider.send("eth_requestAccounts", []);
    signer = provider.getSigner();
    registry = new ethers.Contract(REGISTRY_ADDRESS, REGISTRY_ABI, signer);

    const address = await signer.getAddress();
    walletStatus.textContent = `Connected: ${address.slice(0, 6)}...${address.slice(-4)}`;
    walletStatus.className = "wallet-status connected";
    connectBtn.textContent = "Disconnect";
    registerBtn.disabled = false;
    formInfo.textContent = "Ready to register your protocol target.";
  } catch (e) {
    console.error(e);
    formInfo.textContent = "Connection failed. Check console for details.";
  }
}

function disconnectWallet() {
  provider = null;
  signer = null;
  registry = null;
  walletStatus.textContent = "Wallet not connected";
  walletStatus.className = "wallet-status";
  connectBtn.textContent = "Connect wallet";
  registerBtn.disabled = true;
  formInfo.textContent = "Connect your wallet to enable registration.";
}

connectBtn.addEventListener("click", async () => {
  if (signer) {
    disconnectWallet();
  } else {
    await connectWallet();
  }
});

window.ethereum?.on("accountsChanged", (accounts) => {
  if (accounts.length === 0) disconnectWallet();
});

registerForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (!signer || !registry) {
    formInfo.textContent = "Please connect your wallet first.";
    return;
  }

  const protocol = protocolAddress.value.trim();
  const metadata = metadataUri.value.trim() || "ipfs://chimera/";
  const maxSpendStt = parseFloat(maxSpend.value.trim()) || 0.25;
  const bountyStt = parseFloat(bountyAmount.value.trim()) || 1;
  const callback = callbackAddress.value.trim() || "0x0000000000000000000000000000000000000000";

  if (!ethers.utils.isAddress(protocol)) {
    formInfo.textContent = "Invalid protocol address.";
    return;
  }

  if (!ethers.utils.isAddress(callback)) {
    formInfo.textContent = "Invalid callback address.";
    return;
  }

  if (bountyStt <= 0) {
    formInfo.textContent = "Bounty must be greater than 0 STT.";
    return;
  }

  const maxSpendWei = ethers.utils.parseEther(String(maxSpendStt));
  const bountyWei = ethers.utils.parseEther(String(bountyStt));

  registerBtn.disabled = true;
  registerBtn.textContent = "Registering...";
  formInfo.textContent = "Sending transaction...";

  try {
    const tx = await registry.registerTarget(protocol, metadata, maxSpendWei, callback, {
      value: bountyWei,
      gasLimit: 300000
    });

    formInfo.textContent = "Waiting for confirmation...";

    const receipt = await tx.wait();

    registerForm.hidden = true;
    registerResult.hidden = false;

    const explorerUrl = `https://shannon-explorer.somnia.network/tx/${receipt.transactionHash}`;
    resultTx.textContent = `Transaction: ${receipt.transactionHash}`;
    resultLink.href = explorerUrl;
  } catch (err) {
    console.error(err);
    registerBtn.disabled = false;
    registerBtn.textContent = "Register target";

    if (err.code === "ACTION_REJECTED" || err.code === 4001) {
      formInfo.textContent = "Transaction was rejected in wallet.";
    } else {
      formInfo.textContent = `Error: ${err.reason || err.message || "Unknown error"}`;
    }
  }
});
