(() => {
  const stage = document.getElementById("stage");
  const ribbon = document.getElementById("ribbon");
  const left = document.getElementById("left");
  const right = document.getElementById("right");
  const scissors = document.getElementById("scissors");
  const openLink = document.getElementById("open-link");
  const canvas = document.getElementById("confetti");
  const ctx = canvas.getContext("2d");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let isCut = false;
  let particles = [];
  let animating = false;

  function setSplit(x) {
    const width = ribbon.clientWidth;
    const at = Math.min(Math.max(x, 24), width - 24);
    left.style.clipPath = `inset(0 ${width - at}px 0 0)`;
    right.style.clipPath = `inset(0 0 0 ${at}px)`;
  }

  function moveScissors(event) {
    scissors.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`;
  }

  ribbon.addEventListener("pointerenter", event => { if (!isCut && event.pointerType === "mouse") scissors.classList.add("show"); });
  ribbon.addEventListener("pointerleave", () => scissors.classList.remove("show"));
  window.addEventListener("pointermove", moveScissors);

  function snipSound() {
    try {
      const audio = new (window.AudioContext || window.webkitAudioContext)();
      const length = Math.floor(audio.sampleRate * 0.09);
      const buffer = audio.createBuffer(1, length, audio.sampleRate);
      const data = buffer.getChannelData(0);
      for (let i = 0; i < length; i += 1) data[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / length, 3);
      const source = audio.createBufferSource();
      const filter = audio.createBiquadFilter();
      const gain = audio.createGain();
      filter.type = "highpass";
      filter.frequency.value = 2400;
      gain.gain.value = 0.5;
      source.buffer = buffer;
      source.connect(filter).connect(gain).connect(audio.destination);
      source.start();
      source.onended = () => audio.close();
    } catch {
      // Sound is optional.
    }
  }

  function burst(x, y) {
    const colors = ["#ffd36e", "#ff6b78", "#7b68ee", "#2da77a", "#ffffff", "#5ab0ff", "#ff9b4a"];
    for (let i = 0; i < 180; i += 1) {
      const angle = Math.random() * Math.PI * 2;
      const speed = 4 + Math.random() * 11;
      particles.push({
        x, y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 7,
        size: 6 + Math.random() * 7,
        color: colors[i % colors.length],
        spin: Math.random() * Math.PI,
        spinSpeed: (Math.random() - 0.5) * 0.35,
        life: 1
      });
    }
    for (let i = 0; i < 90; i += 1) {
      particles.push({
        x: Math.random() * canvas.width,
        y: -20 - Math.random() * canvas.height * 0.5,
        vx: (Math.random() - 0.5) * 2,
        vy: 2 + Math.random() * 3,
        size: 6 + Math.random() * 6,
        color: colors[i % colors.length],
        spin: Math.random() * Math.PI,
        spinSpeed: (Math.random() - 0.5) * 0.25,
        life: 1
      });
    }
    if (!animating) {
      animating = true;
      requestAnimationFrame(draw);
    }
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    particles = particles.filter(p => p.life > 0 && p.y < canvas.height + 40);
    for (const p of particles) {
      p.vx *= 0.985;
      p.vy = p.vy * 0.985 + 0.28;
      p.x += p.vx;
      p.y += p.vy;
      p.spin += p.spinSpeed;
      if (p.vy > 0) p.life -= 0.004;
      ctx.save();
      ctx.globalAlpha = Math.max(p.life, 0);
      ctx.translate(p.x, p.y);
      ctx.rotate(p.spin);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2 + Math.abs(Math.sin(p.spin)) * p.size / 2);
      ctx.restore();
    }
    if (particles.length) requestAnimationFrame(draw);
    else animating = false;
  }

  function resize() {
    canvas.width = window.innerWidth;
    canvas.height = window.innerHeight;
  }
  window.addEventListener("resize", resize);
  resize();

  function cut(clientX, clientY) {
    if (isCut) return;
    isCut = true;
    const rect = ribbon.getBoundingClientRect();
    setSplit(clientX - rect.left);
    scissors.classList.add("snip");
    snipSound();
    setTimeout(() => {
      stage.classList.add("cut");
      scissors.classList.remove("show");
      ribbon.setAttribute("aria-label", "The ribbon has been cut");
      openLink.tabIndex = 0;
      if (!reduceMotion) burst(clientX, clientY);
      setTimeout(() => openLink.focus({ preventScroll: true }), reduceMotion ? 0 : 1500);
    }, 130);
  }

  ribbon.addEventListener("click", event => cut(event.clientX, event.clientY));
  ribbon.addEventListener("keydown", event => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    const rect = ribbon.getBoundingClientRect();
    cut(rect.left + rect.width / 2, rect.top + rect.height / 2);
  });

  document.getElementById("reset").addEventListener("click", () => {
    isCut = false;
    particles = [];
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    stage.classList.remove("cut");
    scissors.classList.remove("snip");
    left.style.clipPath = "";
    right.style.clipPath = "";
    openLink.tabIndex = -1;
    ribbon.setAttribute("aria-label", "Cut the ribbon");
    ribbon.focus();
  });

  setSplit(ribbon.clientWidth / 2);
  window.addEventListener("resize", () => { if (!isCut) setSplit(ribbon.clientWidth / 2); });
})();
