/**
 * The page images of one document: each page rendered once, when a cell first
 * asks for it, one at a time, and the files deleted by `clear`.
 */
export class PageImages {
  private readonly files = new Map<number, string>();
  /** Cells waiting for a page, longest waiting first. */
  private readonly waiting = new Map<number, (uri: string) => void>();
  private isRendering = false;
  /** Counts `clear` calls: a render started before one is not kept. */
  private generation = 0;

  constructor(
    private readonly render: (page: number) => Promise<string | undefined>,
    private readonly deleteFile: (uri: string) => void,
  ) {}

  /** Returns a function that takes the request back, for a cell that left the screen. */
  request(page: number, onImage: (uri: string) => void): () => void {
    const uri = this.files.get(page);
    if (uri !== undefined) {
      onImage(uri);
      return () => {};
    }
    this.waiting.set(page, onImage);
    void this.renderNext();
    return () => {
      if (this.waiting.get(page) === onImage) this.waiting.delete(page);
    };
  }

  clear(): void {
    this.generation += 1;
    this.waiting.clear();
    for (const uri of this.files.values()) this.deleteFile(uri);
    this.files.clear();
  }

  private async renderNext(): Promise<void> {
    if (this.isRendering) return;
    this.isRendering = true;
    for (;;) {
      const next = this.waiting.keys().next();
      if (next.done) break;
      const page = next.value;
      const { generation } = this;
      // A page that fails, or whose document was closed, keeps its blank cell.
      const uri = await this.render(page).catch(() => undefined);
      if (generation !== this.generation) {
        if (uri !== undefined) this.deleteFile(uri);
        continue;
      }
      const onImage = this.waiting.get(page);
      this.waiting.delete(page);
      if (uri === undefined) continue;
      this.files.set(page, uri);
      onImage?.(uri);
    }
    this.isRendering = false;
  }
}
