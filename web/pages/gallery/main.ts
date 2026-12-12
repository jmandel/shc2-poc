// Manual navigation keeps a symbol steady while someone is scanning it.
const gallery = document.querySelector<HTMLElement>(".gallery")!;
const slides = Array.from(gallery.querySelectorAll<HTMLElement>("[data-card]"));
const dots = Array.from(gallery.querySelectorAll<HTMLButtonElement>(".gallery-dots button"));
let active = 0;
function show(next: number) {
  active = (next + slides.length) % slides.length;
  slides.forEach((slide, index) => {
    slide.hidden = index !== active;
    dots[index].setAttribute("aria-pressed", String(index === active));
  });
  gallery.querySelector("#position")!.textContent = active + 1 + " of " + slides.length;
}
dots.forEach((button, index) => (button.onclick = () => show(index)));
gallery.querySelectorAll<HTMLButtonElement>("[data-move]").forEach((button) => {
  button.onclick = () => show(active + Number(button.dataset.move));
});
gallery.addEventListener("keydown", (event) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
  event.preventDefault();
  show(active + (event.key === "ArrowLeft" ? -1 : 1));
  dots[active].focus();
});
