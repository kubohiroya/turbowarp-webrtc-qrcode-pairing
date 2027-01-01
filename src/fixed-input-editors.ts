import { createFixedInputOwnerEditors } from "@kubohiroya/turbowarp-extension-data-editor";
import schemas from "../schemas/block-editor-fixed-inputs.schema.json" with { type: "json" };

const editors = createFixedInputOwnerEditors({
  extensionId: "kubohiroyawebrtcqrcodepairing",
  repository: "turbowarp-webrtc-qrcode-pairing",
  schemas,
});

export const fixedInputEditorOptions = editors.options;
export const registerFixedInputEditors = editors.register;
