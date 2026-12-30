import newsreader from "@fontsource-variable/newsreader/LICENSE?raw";
import source from "@fontsource-variable/source-sans-3/LICENSE?raw";
import spline from "@fontsource-variable/spline-sans-mono/LICENSE?raw";

const licenses = () =>
  new Response([newsreader, source, spline].join("\n\n"), {
    headers: { "Content-Type": "text/plain; charset=utf-8" },
  });

export { licenses as GET };
