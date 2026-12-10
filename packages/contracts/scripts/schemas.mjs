import { mkdir, writeFile } from "node:fs/promises";
import { z } from "zod";
import * as contracts from "../dist/index.js";

const output = new URL("../schemas/", import.meta.url);
await mkdir(output, { recursive: true });

const named = Object.entries(contracts).filter(([name]) => name.endsWith("Schema"));
const ipc = Object.entries(contracts.ipcRequests).flatMap(([channel, { args, result }]) => [
  [`ipc-${channel}-args`, args],
  [`ipc-${channel}-result`, result],
]);
for (const [name, schema] of [...named, ...ipc]) {
  const filename = name.replace(/Schema$/, "").replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  const contents = z.toJSONSchema(schema);
  await writeFile(new URL(`${filename}.schema.json`, output), JSON.stringify(contents, null, 2) + "\n");
}
