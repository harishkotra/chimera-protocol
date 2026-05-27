const stream = document.querySelector("#stream");

const lines = [
  "[block 1249132] telemetry: Somnia Shannon latency 184ms",
  "[agent] target registered: MockDeFiPool",
  "[state] reserveA=500000000000000000000000 reserveB=500000000000000000000000",
  "[llm] deterministic request temperature=0.0 format=json",
  "[llm] {\"exploitFound\":true,\"amountIn\":\"1000000000000000000\",\"minAmountOut\":\"495000000000000000000000\"}",
  "[executor] prepared approve + unsafeSwap multicall",
  "[audit] simulation packaged for bounded testnet execution"
];

let index = 0;

function render() {
  const visible = [];
  for (let offset = 0; offset < lines.length; offset += 1) {
    visible.push(lines[(index + offset) % lines.length]);
  }
  stream.textContent = visible.join("\n");
  index = (index + 1) % lines.length;
}

render();
setInterval(render, 1800);
