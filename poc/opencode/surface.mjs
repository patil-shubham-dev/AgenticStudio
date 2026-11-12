import { OpenCode } from "@opencode/client";
import { Service } from "@opencode/client/service";

const endpoint = await Service.ensure({ version: (v) => v.startsWith("2.") });
console.log("endpoint.url =", endpoint.url);

const client = OpenCode.make({ baseUrl: endpoint.url, headers: Service.headers(endpoint) });

console.log("client resources:", Object.keys(client).join(", "));
for (const [res, val] of Object.entries(client)) {
  if (val && typeof val === "object") {
    console.log(`  ${res}:`, Object.keys(val).filter((k) => typeof val[k] === "function").join(", "));
  }
}

const info = await client.server.info();
console.log("server.info:", JSON.stringify(info).slice(0, 300));
