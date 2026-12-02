export const MAX_SKILL_PATH = 300;

export type CatalogFrontmatter = Readonly<
  Record<string, string | boolean | readonly string[] | Readonly<Record<string, string>>>
> & {
  readonly name: string;
  readonly description: string;
  readonly license?: string;
  readonly compatibility?: string;
  readonly metadata?: Readonly<Record<string, string>>;
  readonly "allowed-tools"?: string | readonly string[];
};
