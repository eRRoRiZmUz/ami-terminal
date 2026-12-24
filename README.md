# Ami Terminal

[English](#english)

Mac, Windows-д зориулсан, төслүүдийг тань төвдөө тавьсан терминал. Монгол, англи хэлтэй, үнэгүй, нээлттэй эхтэй.

![Ami Terminal-ын цонх](docs/shot-mn.jpg)

## Юу хийдэг вэ

- **Төслүүд.** Зүүн талд төсөл бүр нэг дүрстэй, өөрийн табтай. Команд оноож өгвөл HUD-ийн жагсаалтаас нэг даралтаар асаана.
- **Таб, хуваасан цонх.** Аппыг дахин нээхэд хавтсуудтайгаа буцаж ирнэ.
- **Командын тэмдэг.** Команд бүрийн хажууд ногоон эсвэл улаан цэг. Гаралтыг хуулах, дахин ажиллуулах, командуудын хооронд үсрэх боломжтой. zsh, bash, PowerShell дээр.
- **Санал болголт.** zsh, bash дээр түүх, файл, git салбар, `package.json` скриптээс. Баруун сум эсвэл End дарж авна.
- **AI.** Дээд талын AI товчоор Claude Code, Codex (ChatGPT) эсвэл Antigravity (Gemini)-г тухайн хавтсандаа асаана. Суугаагүй бол албан ёсны суулгагчийг нь командын мөрөнд тавина. Бүртгэлдээ AI програм дотроо нэвтэрнэ, Ami нууц үг, түлхүүрийг тань хардаггүй.
- **Командын цэс.** Бүх үйлдлийг нэрээр нь хайж ажиллуулна.
- **Хайлт.** Терминал доторх бичвэрээс хайна.
- **Холбоос, файлын зам.** Command (Windows дээр Ctrl) дараад товшиж нээнэ. Скрипт, програмыг нээхгүй, хавтсыг нь харуулна.
- **HUD.** Цаг, CPU, санах ой, сүлжээ, git, ажиллаж байгаа dev сервер.
- **Ultron.** Таны компьютер дээр ажилладаг туслах. Алдааг тайлбарлаж, командыг мөрөнд тавина, өөрөө ажиллуулахгүй. Заавал биш, тусад нь суулгана (5 GB орчим).
- **Тохиргоо.** Хэл, өнгө, фонт, үсгийн хэмжээ, эффект.

## Товчлол

| Үйлдэл | Mac | Windows |
|---|---|---|
| Командын цэс | Shift Command P | Ctrl Shift P |
| AI | Command I | Ctrl Shift I |
| Хайлт | Command F | Ctrl Shift F |
| Тохиргоо | Command , | Ctrl , |
| Шинэ таб | Command T | Ctrl Shift T |
| Баруун тийш, доош хуваах | Command D, Shift Command D | Ctrl Shift D, Ctrl Shift E |
| Хаах | Command W | Ctrl Shift W |
| HUD | Command J | Ctrl Shift J |

Бусад нь командын цэсэнд нэрийнхээ хажууд бичигдсэн.

## Суулгах

Mac дээр Apple silicon, Intel хоёуланд тохирох DMG, Windows дээр setup файлтай. Апп Apple болон Microsoft-оор баталгаажаагүй. Mac дээр анх нээхэд System Settings, Privacy & Security хэсэгт Open Anyway дарна. Windows хувилбарыг жинхэнэ компьютер дээр хараахан туршаагүй, Intel Mac дээр мөн адил.

Хавтас эсвэл `.command` файлыг Finder-ээс Ami-аар нээж болно. Скрипт командын мөрөнд хүлээх бөгөөд Enter дарахад л ажиллана.

## English

A terminal for Mac and Windows built around your projects. In Mongolian and English, free and open source.

- **Projects.** Each one is an icon on the left with its own tabs. Give it a command and the list in the HUD starts it with one click.
- **Tabs and split panes** that come back with their folders when you open the app again.
- **Command marks.** A green or red dot beside every command, to copy its output, run it again or jump between commands. In zsh, bash and PowerShell.
- **Suggestions** in zsh and bash from your history, files, git branches and `package.json` scripts. Press the right arrow key or End to take one.
- **AI.** The AI button starts Claude Code, Codex (ChatGPT) or Antigravity (Gemini) in your folder. If it is missing, its official installer waits in the command line. You sign in inside that program, so Ami never sees your password or key.
- **Command palette** with every action, and **search** in the terminal's text.
- **Links and file paths** open with Command click (Ctrl on Windows). Scripts and programs are only shown in their folder.
- **HUD** with the clock, CPU, memory, network, git and running dev servers.
- **Ultron**, an optional assistant that runs on your own computer (a separate download of about 5 GB). It explains errors and puts commands in the command line, but never runs them.
- **Settings** for language, colours, font, text size and effects.

The Mac app is one DMG for Apple silicon and Intel, the Windows app a setup file. Neither is signed by a registered developer or notarized: on a Mac, choose Open Anyway in System Settings, Privacy & Security the first time. The Windows version has not been tried on a real computer yet, and neither has the Mac version on an Intel Mac.

Folders and `.command` files can be opened with Ami from Finder. A script waits in the command line until you press Enter.

## Build it yourself

You need Node.js 22.18 or newer, [Rust](https://rustup.rs), and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm ci
npm test
npx tauri build
```

`npm run dev` and `http://localhost:1420/?mock` show the interface in a browser with made-up data. The website is a project of its own, [ami-web](https://github.com/eRRoRiZmUz/ami-web).

## Licence

MIT, see [LICENSE](LICENSE). The orb comes from [OpenUltron](https://github.com/codeWithNitish01/OpenUltron) under the Apache License 2.0, see [licenses](licenses). The same folder lists the libraries inside the app. Ami is not an official version of OpenUltron.
