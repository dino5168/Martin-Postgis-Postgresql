export interface Chapter {
  id: string;
  part: string;
  title: string;
  /** One line shown on the home page and in the sidebar tooltip. */
  summary: string;
  render: () => Array<HTMLElement>;
}
