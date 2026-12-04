// Filter buttons and the full-screen viewer. The page works without this file;
// it just opens images directly instead.
(function () {
  const prints = window.PRINTS || [];
  const figures = Array.from(document.querySelectorAll(".print"));
  const box = document.getElementById("lightbox");
  const img = box.querySelector("img");
  const title = box.querySelector(".t");
  const details = box.querySelector(".d");
  let current = 0;

  // Filters
  document.querySelectorAll(".filters button").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".filters button").forEach((b) => b.classList.toggle("on", b === btn));
      const f = btn.dataset.filter;
      figures.forEach((fig) => { fig.hidden = f !== "" && fig.dataset.section !== f; });
    });
  });

  const visible = () => figures.filter((f) => !f.hidden).map((f) => Number(f.dataset.i));

  function show(i) {
    const p = prints[i];
    if (!p) return;
    current = i;
    img.src = p.full;
    img.width = p.w;
    img.height = p.h;
    img.alt = p.title || "Print";
    title.textContent = p.title;
    details.textContent = p.details;
  }
  function step(dir) {
    const list = visible();
    const pos = list.indexOf(current);
    show(list[(pos + dir + list.length) % list.length]);
  }

  if (!box.showModal) return; // very old browser: plain links still work

  figures.forEach((fig) => {
    fig.querySelector("a").addEventListener("click", (e) => {
      e.preventDefault();
      show(Number(fig.dataset.i));
      box.showModal();
    });
  });
  box.querySelector(".close").addEventListener("click", () => box.close());
  box.querySelector(".prev").addEventListener("click", () => step(-1));
  box.querySelector(".next").addEventListener("click", () => step(1));
  box.addEventListener("click", (e) => { if (e.target === box || e.target.tagName === "FIGURE") box.close(); });
  document.addEventListener("keydown", (e) => {
    if (!box.open) return;
    if (e.key === "ArrowLeft") step(-1);
    if (e.key === "ArrowRight") step(1);
  });

  // Swipe on phones
  let x0 = null;
  box.addEventListener("touchstart", (e) => { x0 = e.touches[0].clientX; }, { passive: true });
  box.addEventListener("touchend", (e) => {
    if (x0 === null) return;
    const dx = e.changedTouches[0].clientX - x0;
    if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
    x0 = null;
  });
})();
