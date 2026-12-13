import type { Shape } from "../../../src/card-shape.ts";
import { describePreparation } from "../../../src/preparation.ts";
import preparation from "../../../preparation.json";
import { examples } from "../explore/data.ts";
import { renderStaticPageHtml } from "../../components/SiteLayout.tsx";

export function cardsPage(shapes: Shape[]) {
  if (shapes.length !== examples.length) throw Error("Every published card type needs an example");
  return renderStaticPageHtml({
    title: "Cards · SMART Health Cards Lab",
    description: "Compare clinical requirements, examples, optional preparation and offline Packs.",
    current: "cards",
    root: "../",
    mainClass: "docpage",
    children: <>
      <div className="pagehead">
        <h1>Cards</h1>
        <p className="lede">What does the recipient need at the next visit? Start with the facts they need,
          then decide how much history to include and what they can read offline.</p>
      </div>
      <nav className="card-index" aria-label="Card types">
        {examples.map(([id, title]) => <a key={id} href={"#" + id}>{title}</a>)}
        <a href="#other">Other records and links</a>
      </nav>
      <section className="card-guide">
        <h2>How to read these examples</h2>
        <p>Each clinical definition has two profiles. <b>Open</b> requires the core and allows additions such as local codes.
          <b> Strict</b> also restricts what else can appear. Missing a required fact fails both. A record that passes either can still exceed one QR.</p>
        <p>The issuer can review a shorter Bundle before encoding. The Pack compresses exactly the selected content.
          The reader <a href="../build/recognition/">checks likely definitions locally</a>. A profile declaration can help find a match.
          Neither a Pack choice nor a signature establishes one.</p>
      </section>
      {examples.map(([id, , sample, caption]) => {
        const shape = shapes.find(s => s.id === id);
        if (!shape?.packs?.length) throw Error("Missing card definition or Pack for " + id);
        const operations = Object.hasOwn(preparation.modules, id) ? describePreparation(id).operations : [];
        return <section className="card-guide" key={id} id={id}>
          <h2>{shape.title}</h2>
          <p><a href={`../view/#${id}/${sample}`}>{caption}</a> · <a href={`../explore/?type=${id}&sample=${sample}`}>Measure fit</a> · <a href={`../codecs/${id}/`}>All examples</a></p>
          <dl>
            <dt>Required core</dt>
            <dd>{shape.type} Bundle · {shape.requires.map(rule => rule.human).join(" · ")}<br/>
              <a href={`../profiles/#${id}`}>Open and strict profiles</a> · <a href={id + ".json"}>Exact rules</a></dd>
            <dt>Issuer preparation</dt>
            <dd>{operations.length ? <details><summary>Optional changes ({operations.length})</summary>
              {operations.map(op => <p key={op.id}><b>{op.label}</b> · {op.description}</p>)}
              <a href="../spec/preparation/">Preparation contract</a></details> : "No dedicated steps. Keep the source or prepare a new Bundle."}</dd>
            <dt>Offline support</dt>
            <dd>Base{shape.packs.map((pack,i) => <span key={pack}>{i ? " · Optional " : " + "}<a href={"../packs/inspector/#" + pack}>{pack}</a></span>)}
              {" · "}<a href={"../view/?offline=" + id}>Preload default</a></dd>
          </dl>
        </section>;
      })}
      <section className="card-guide" id="other">
        <h2>Other records and links</h2>
        <p>A <a href="../packs/#base">generic Bundle</a> can use Base without claiming any clinical type.
          A <a href="../view/#ips-full/shlink-only-compact">standalone SMART Health Link</a> carries access details with no inline Bundle.
          A <a href="../view/#ips-full/hybrid-ips-with-shlink">hybrid card</a> keeps a summary readable offline and links to more detail.</p>
        <p>For any of these, <a href="../learn/trust/">authentication is optional</a>. Choose a QR, file or link text for delivery.
          Opening a linked record may require network access and its own verification.</p>
        <a href="../build/define/">Define a card type</a> · <a href="../packs/">Browse compression Packs</a>
      </section>
    </>,
  });
}
