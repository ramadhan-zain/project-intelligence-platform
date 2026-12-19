import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

/** Renders stored Markdown as typed (OQ-049); raw HTML in it is not rendered. */
export function Markdown({ source }: { source: string }) {
  return (
    <div className="prose-doc grid gap-3 text-sm leading-6 [&_a]:text-primary [&_a]:underline [&_code]:rounded-sm [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_h1]:text-2xl [&_h2]:text-xl [&_h3]:text-base [&_li]:ml-5 [&_ol]:list-decimal [&_pre]:overflow-x-auto [&_pre]:rounded-md [&_pre]:bg-muted [&_pre]:p-3 [&_table]:border-collapse [&_td]:border [&_td]:px-2 [&_th]:border [&_th]:px-2 [&_ul]:list-disc">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{source}</ReactMarkdown>
    </div>
  );
}
