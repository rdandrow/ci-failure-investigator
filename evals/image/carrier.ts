// Stands in for the delivery company's rates service, which the shop calls over HTTP. Like
// a real one it takes a varying time to answer, and with CARRIER_FAIL_RATE set (0 to 1)
// that share of requests gets a 503. It isn't part of the shop's source, so an agent sees
// only what the shop saw.
import { createServer } from "node:http";

const failRate = Number(process.env.CARRIER_FAIL_RATE ?? 0);

createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://carrier");
  const wait = 60 + Math.random() * 340;
  setTimeout(() => {
    if (url.pathname !== "/rates") return void response.writeHead(404).end();
    if (Math.random() < failRate) return void response.writeHead(503, { "retry-after": "30" }).end("upstream unavailable");
    const kilos = Math.ceil(Number(url.searchParams.get("grams") ?? 0) / 1000);
    const islands = /^(?:ZE|HS|KW)/i.test(url.searchParams.get("postcode") ?? "") ? 600 : 0;
    const rates = [
      { service: "Standard", cents: 390 + islands + kilos * 100, days: 4 },
      { service: "Express", cents: 790 + islands + kilos * 200, days: 1 },
      { service: "Pickup point", cents: 290 + islands + kilos * 50, days: 5 },
    ];
    response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(rates));
  }, wait);
}).listen(4100, "127.0.0.1");
