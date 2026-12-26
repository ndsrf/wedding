/** Triggers a browser download from an API response, named after its Content-Disposition. */
export async function downloadBlob(response: Response, fallbackName: string) {
  const contentDisposition = response.headers.get('Content-Disposition');
  const match = contentDisposition?.match(/filename="(.+)"/);
  const filename = match ? match[1] : fallbackName;

  const blob = await response.blob();
  const url = window.URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  window.URL.revokeObjectURL(url);
  document.body.removeChild(a);
}
