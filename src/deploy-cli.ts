import { loadConfig } from "./config.js";
import { deployBridge } from "./deploy.js";

const config = loadConfig();
const result = deployBridge(config);

console.log(JSON.stringify(result, null, 2));
