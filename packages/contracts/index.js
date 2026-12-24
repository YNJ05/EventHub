const fs = require("node:fs");
const path = require("node:path");
const ajv = new (require("ajv"))();
require("ajv-formats")(ajv);
const spec = require("yaml").parse(
  fs.readFileSync(
    path.join(__dirname, "../../docs/conception-node/openapi.yaml"),
    "utf8",
  ),
);
exports.isHold = ajv.compile(spec.components.schemas.Hold);
exports.isUuid = ajv.compile({ type: "string", format: "uuid" });
exports.isCatalogMessage = ajv.compile(
  require("../../docs/conception-node/messages.schema.json"),
);
