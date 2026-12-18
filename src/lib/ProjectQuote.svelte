<!-- The motto atop Project sort and Pick projects, lettered in rainbow WordArt. -->
<figure class="project-quote">
  <blockquote>
    <span>Refuse almost everything. Do almost nothing. But the things you do, do them all the way.</span>
  </blockquote>
  <figcaption>— Derek Sivers</figcaption>
</figure>

<style>
  .project-quote {
    margin: 0;
    padding: 0.2em 0.5em 0;
    text-align: center;
  }

  /* The block tilts and casts the extruded depth; the inline span below
     carries the rainbow so every wrapped line gets the whole spectrum.
     Dark edges and depth keep the letters readable on light and dark
     papers alike. */
  blockquote {
    margin: 0 auto;
    max-width: 30em;
    font-size: var(--project-quote-size, 22px);
    font-weight: 900;
    font-style: normal;
    line-height: 1.22;
    letter-spacing: 0.01em;
    text-wrap: balance;
    filter:
      drop-shadow(0.03em 0.03em 0 #2b0b63)
      drop-shadow(0.03em 0.03em 0 #2b0b63)
      drop-shadow(0.03em 0.03em 0 #2b0b63);
    transform: rotate(-1.5deg) skewX(-8deg);
  }

  blockquote span {
    padding: 0 0.1em;
    background-image: linear-gradient(
      100deg,
      #ff2d6f 0%,
      #ff8a1f 20%,
      #ffd21f 38%,
      #3ed16b 56%,
      #1fb8ff 74%,
      #7a4dff 90%,
      #d23cff 100%
    );
    -webkit-box-decoration-break: clone;
    box-decoration-break: clone;
    -webkit-background-clip: text;
    background-clip: text;
    -webkit-text-fill-color: transparent;
    -webkit-text-stroke: max(0.5px, 0.035em) #3b0f86;
  }

  figcaption {
    margin-top: 8px;
    color: var(--muted);
    font-size: 13px;
  }

  @media (forced-colors: active) {
    blockquote {
      filter: none;
    }

    blockquote span {
      background: none;
      -webkit-text-fill-color: currentColor;
      -webkit-text-stroke: 0;
    }
  }
</style>
