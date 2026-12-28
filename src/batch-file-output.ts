import { filePickers } from "./gate-file-output.ts";

const types: Record<string, string> = {
  csv: "text/csv",
  json: "application/json",
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  bmp: "image/bmp",
  tif: "image/tiff",
  emf: "image/emf",
  svg: "image/svg+xml",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function downloadBatchFile(blob: Blob, filename: string) {
  const link = document.createElement("a");
  link.download = filename;
  link.href = URL.createObjectURL(blob);
  try {
    link.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
}

// Table and heat windows can be open together. Never queue a second request
// behind the first one, since the second click's user activation would expire.
let saving = false;

export async function saveBatchFile(filename: string, render: () => Blob | Promise<Blob>) {
  if (saving) return "busy";
  saving = true;
  try {
    let file: FileSystemFileHandle | undefined;
    const ext = filename.slice(filename.lastIndexOf(".") + 1);
    const picker = filePickers();
    // Call the picker during the click, before encoding images or long CSVs.
    try {
      if (typeof picker.showSaveFilePicker === "function") {
        file = await picker.showSaveFilePicker({
          id: "flowforge-batch",
          suggestedName: filename,
          types: [{ description: ext.toUpperCase(), accept: { [types[ext]]: ["." + ext] } }],
          excludeAcceptAllOption: true,
        });
      }
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
      if (error.name === "AbortError") return "cancelled";
      // A sandbox can expose the API while blocking the native dialog.
      if (error.name !== "SecurityError" && error.name !== "NotSupportedError") throw error;
    }
    const blob = await render();
    if (!file) {
      downloadBatchFile(blob, filename);
      return "downloaded";
    }
    // After a destination is selected, never redirect failures to Downloads.
    const stream = await file.createWritable();
    try {
      await stream.write(blob);
      await stream.close();
      return "saved";
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
  } finally {
    saving = false;
  }
}
