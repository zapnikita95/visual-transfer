"""Fullscreen sender studio: pick a file, preview time, play VD04 states."""
from __future__ import annotations

import os
import sys
import tkinter as tk
from tkinter import filedialog, messagebox

from PIL import Image, ImageTk

sys.path.insert(0, os.path.dirname(__file__))
from protocol import CAP, MAX_SIZE
from vd04 import build_packets, render_transfer


class Studio(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Visual Transfer · студия")
        self.configure(bg="#161310")
        self.geometry("720x420")
        self.path = None
        self.frames = []
        self.meta = None
        self.playing = False
        self.index = 0
        self.photo = None
        self.fps = tk.DoubleVar(value=15)
        tk.Label(self, text="Показать файл экраном", fg="#f4ece1", bg="#161310", font=("Segoe UI", 20)).pack(pady=(24, 8))
        tk.Label(self, text="Выберите файл, проверьте прогноз и откройте код на весь экран.", fg="#cbbba6", bg="#161310").pack()
        tk.Button(self, text="Выбрать файл", command=self.pick, bg="#e7c27d", fg="#23180c", relief="flat", padx=16, pady=8).pack(pady=16)
        self.info = tk.Label(self, text="Файл ещё не выбран.", fg="#f4ece1", bg="#161310", justify="left")
        self.info.pack()
        row = tk.Frame(self, bg="#161310")
        row.pack(pady=16)
        tk.Label(row, text="Состояний в секунду", fg="#cbbba6", bg="#161310").pack(side="left")
        tk.Spinbox(row, from_=1, to=30, increment=0.5, textvariable=self.fps, width=6).pack(side="left", padx=8)
        tk.Button(self, text="Показать код", command=self.play, bg="#7dcea0", fg="#102016", relief="flat", padx=16, pady=8).pack()

    def pick(self):
        path = filedialog.askopenfilename()
        if not path:
            return
        data = open(path, "rb").read()
        name = os.path.basename(path).encode("utf-8")
        if not data or len(data) > MAX_SIZE or len(name) > 63:
            messagebox.showerror("Файл", "Нужен непустой файл до 16 МиБ с коротким именем.")
            return
        packets, meta = build_packets(data, name, overhead=0.10)
        self.path = path
        self.meta = meta
        self.frames = render_transfer(packets, meta)
        seconds = len(self.frames) / max(self.fps.get(), 1)
        useful = int(len(data) * 8 / max(seconds, 0.001))
        self.info.config(text=f"{os.path.basename(path)}\n{len(data)} байт · {meta['k']} частей · {len(self.frames)} состояний\nоколо {seconds:.1f} с при {self.fps.get()} кадр/с\nёмкость символа {meta['symbol_size']} байт · прогноз {useful} бит/с без потерь камеры")

    def play(self):
        if not self.frames:
            messagebox.showinfo("Студия", "Сначала выберите файл.")
            return
        self.playing = True
        self.index = 0
        win = tk.Toplevel(self)
        win.configure(bg="white")
        win.attributes("-fullscreen", True)
        label = tk.Label(win, bg="white")
        label.pack(expand=True)
        delay = max(1, int(1000 / max(self.fps.get(), 1)))

        def tick():
            if not self.playing or not win.winfo_exists():
                return
            image = self.frames[self.index % len(self.frames)]
            screen_w = win.winfo_screenwidth()
            screen_h = win.winfo_screenheight()
            fitted = image.resize((screen_w, screen_h), Image.Resampling.NEAREST)
            self.photo = ImageTk.PhotoImage(fitted)
            label.configure(image=self.photo)
            self.index += 1
            win.after(delay, tick)

        def stop(_event=None):
            self.playing = False
            win.destroy()

        win.bind("<Escape>", stop)
        win.bind("<Button-1>", stop)
        tick()


if __name__ == "__main__":
    Studio().mainloop()
