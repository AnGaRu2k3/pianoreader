# Bàn giao: làm tiếp trên máy Mac

Cập nhật 03/12/2026, trên Windows 11. Mã nguồn ở nhánh `main`: đọc nhiều trang, sửa ảnh chụp sách, âm thanh mới với nhiều lựa chọn tiếng.

## 1. Chạy trên Mac

Cần git, Python 3, có mạng. Bản clone chiếm khoảng 320 MB (model nằm thẳng trong git, không dùng LFS).

```bash
git clone https://github.com/AnGaRu2k3/pianoreader.git sheet2piano
cd sheet2piano
python3 web/serve.py 8123
```

Mở http://localhost:8123, đợi "Ready", bấm **Add pages** (chọn được nhiều ảnh, mỗi ảnh một trang, theo thứ tự; cũng kéo thả hoặc dán được), nhận dạng xong thì bấm **Play** (hoặc phím cách). Ảnh chụp sách: bấm **Edit** trên trang để xoay, cắt, hoặc **Split in two** nếu ảnh chụp cả hai trang sách mở.

- Chưa có `python3`: chạy `xcode-select --install`.
- Không mở thẳng `web/index.html`: cần header COOP/COEP do `serve.py` gửi để có SharedArrayBuffer.
- Nên thử bằng Chrome trước. Chưa thử Mac hay Safari.
- Bản web không cần `.venv` hay gói Python nào.

Dùng Claude Code trên Mac: `.claude/launch.json` nằm ngoài repo (thư mục cha) và trỏ tới Python của Windows. Muốn dùng lại thì tạo `.claude/launch.json` ở thư mục mở bằng Claude. Nội dung nếu mở thẳng thư mục repo:

```json
{
  "version": "0.0.1",
  "configurations": [
    {
      "name": "sheet2piano-web",
      "runtimeExecutable": "python3",
      "runtimeArgs": ["web/serve.py", "8123"],
      "port": 8123
    }
  ]
}
```

## 2. Những thứ KHÔNG có trong git

| Thứ | Cách xử lý trên Mac |
|---|---|
| `bai1.jpg`, `.mid`, `.musicxml`, `.wav` (bản nhạc thử, bị `.gitignore` chặn) | Tự chép riêng nếu cần; `bai1.jpg` là ảnh để thử nhận dạng |
| `.venv/` | Không chép sang được, tạo lại khi cần (mục 5) |
| `local.properties` | Chỉ cho Android, tạo lại với đường dẫn SDK trên Mac |
| `.gradle/` | Không cần |

## 3. Cấu trúc

Luồng web: một hoặc nhiều ảnh (mỗi ảnh một trang) → homr (Python chạy trong trình duyệt), từng trang một → MusicXML từng trang → gộp → danh sách nốt → phát và vẽ nốt rơi.

| File | Việc |
|---|---|
| `web/serve.py` | Server tĩnh, thêm header COOP/COEP |
| `web/index.html`, `web/app.js` | Giao diện, danh sách trang và hàng đợi nhận dạng, hiện sheet bằng OpenSheetMusicDisplay |
| `web/photo.js` | Mở ảnh theo hướng EXIF, xoay, cắt, tách ảnh đôi trang sách, thu nhỏ (cạnh dài ≤ 3200 px) trước khi nhận dạng |
| `web/merge.js` | Gộp MusicXML các trang: nối ô nhịp, đánh số lại, bỏ khoá/nhịp/clef lặp ở chỗ nối |
| `web/repair.js` | Sửa ô nhịp homr tính sai thời gian (dài hơn số chỉ nhịp): xếp lại nốt theo từng giọng |
| `web/ottava.js` | Dấu 8va/8vb/15ma/15mb người dùng khai báo: nâng/hạ quãng tám và ghi `<octave-shift>` vào MusicXML |
| `web/omr-worker.js` | Chạy Pyodide và homr 0.7.1 (`vendor/homr.zip`) |
| `web/ort_shim.py` | Giả lập `onnxruntime` cho homr, chuyển lệnh sang `ort-worker.js` |
| `web/ort-worker.js` | Chạy model ONNX bằng onnxruntime-web |
| `web/decoder_patch.py` | Thay vòng giải mã của homr bằng một lần gọi `decoder_loop.onnx` |
| `web/score.js` | MusicXML → nốt (bản port của `MusicXmlParser.java`, thêm phần biểu cảm, xem mục 4) |
| `web/player.js` | Phát nhạc với 7 lựa chọn tiếng (5 bộ sample, 2 tiếng tổng hợp), lực bấm, reverb, compressor |
| `web/roll.js` | Nốt rơi, bàn phím 88 phím, hiệu ứng |
| `web/models/` | Model segnet, encoder, decoder_loop |
| `tools/make_decoder_loop.py` | Tạo lại `decoder_loop.onnx` từ decoder gốc |
| `app/` | App Android Java: mở MusicXML/MXL rồi phát; chưa có nhận dạng ảnh |

## 4. Điều cần nhớ khi sửa

- Segnet và encoder chạy WebGPU (không có thì về CPU). Decoder cố ý chạy CPU: ghi chú trong mã là GPU chậm hơn khoảng 6 lần.
- Giới hạn 4 luồng là cố ý: 8 luồng bị nghẽn khi máy bận (ghi chú trong `ort-worker.js`). Các số này đo trên Windows, Mac có thể khác.
- Worker Python bị chặn bằng `Atomics.wait` khi chờ model; dữ liệu trả về qua SharedArrayBuffer theo khối 8 MB.
- `score.js` và `MusicXmlParser.java` cùng logic đọc nốt, lặp lại và dấu nối: sửa một bên thì xem bên kia. Riêng phần biểu cảm chỉ có ở bản web, Android chưa có: dynamics (p, f, sfz…) → lực bấm; accent, staccato, tenuto, luyến (slur) → độ to và độ dài nốt; nốt hoa mỹ (grace) phát ngay trước nốt chính; trill/mordent/turn bung thành các nốt thật theo khoá; tremolo (gạch chéo trên đuôi nốt) bung thành nốt lặp: 1 gạch móc đơn, 2 móc kép, 3 móc ba; hợp âm rải (arpeggiate) rải từ dưới lên, riêng từng tay, 0,045 giây mỗi nốt (rải nhanh, ngắn hơn một nốt móc kép; hợp âm nhiều nốt rải nhanh hơn để cả chuỗi không quá 0,25 giây); roll dời cả thanh nốt rải và nốt hoa mỹ theo `shift` (cả đầu lẫn cuối), nên hợp âm rải vẫn so le khi đang vang và phím sáng lần lượt, như MuseScore. homr chỉ gắn dấu rải hoặc tremolo vào một nốt của hợp âm, nên `shareChordMarks` áp dụng cho cả hợp âm cùng part, cùng khuông, cùng thời điểm. homr ghi mọi tremolo là start/stop (kiểu tremolo hai nốt), nhưng app phát như tremolo một nốt, loại hay gặp trong nhạc piano. Ngoại lệ (`pairTremolos`): nếu trong một ô, một bè của một tay chỉ gồm các cặp "hợp âm rồi một nốt cao hơn" và có ít nhất một cặp mang dấu tremolo, thì mọi cặp trong bè đó là tremolo hai nốt: hợp âm và nốt kia luân phiên nhanh. Các cặp chia đều thời gian chúng chiếm, và kéo dài tới hợp âm kế tiếp của tay đó nếu homr đọc thiếu trường độ (Golden Hour ô 28, 36, 65, 73; đã so với MuseScore). `delayRuns`: một chuỗi nốt đều (≥3 nốt, từ móc đơn trở xuống) bắt đầu cùng lúc với một nốt ngân ở bè khác và kết thúc sớm đúng một nốt trước khi nốt ngân hết, là chỗ homr đặt dấu lặng ở cuối thay vì đầu chuỗi; app lùi cả chuỗi một nốt. Roll tô màu như MuseScore: tay phải (khuông trên) xanh dương, tay trái (khuông dưới) xanh lá (`note.left`). homr hay thấy tremolo không có thật trên hợp âm ngân dài; app bỏ tremolo nếu cùng tay đó còn bắt đầu nốt khác trong lúc hợp âm ngân (một tay không thể vừa gõ lặp vừa chạy nốt); fermata giãn thời gian; tempo đọc từ `<sound tempo>` hoặc `<metronome>` nếu có.
- Âm thanh: menu **Sound** có 7 tiếng, khai báo trong mảng `SOUNDS` của `player.js`. Grand piano (mặc định, 30 sample Salamander cách nhau 3 nửa cung, A0–C8), Piano 2, Organ, Harp, Nylon guitar (bộ tonejs-instruments, CC-BY 3.0) và Electric piano, Music box (tổng hợp bằng Web Audio, không tải gì). Sample của một tiếng chỉ tải khi chọn tiếng đó lần đầu. Khi tải, độ to các bộ được cân bằng tự động theo RMS nửa giây đầu của sample, rồi chỉnh thêm bằng `gain`: đã đo bằng OfflineAudioContext, cả 7 tiếng to gần bằng nhau và Grand piano giữ đúng độ to cũ. Lowpass theo lực bấm (piano, harp, guitar), pan theo cao độ, reverb tự tạo (không tải file), compressor chống vỡ tiếng. Tiếng đã chọn, âm lượng và reverb lưu trong `localStorage`; đổi tiếng khi đang phát thì phát tiếp từ chỗ cũ.
- 8va/8vb: homr không đọc được, nên người dùng khai báo trong mục **Octave lines** (ô nhịp từ–đến, tay phải/trái, loại). `ottava.js` nâng hoặc hạ cao độ các nốt đó và thêm `<octave-shift>`, nên tiếng, sheet (có ngoặc 8va) và file Save MusicXML đều đúng. Chỉ áp dụng khi mọi trang đã đọc xong, vì trước đó số ô nhịp còn lệch. Danh sách lưu trong `localStorage`, khoá là hash MusicXML của trang 1: cùng ảnh luôn đọc ra cùng kết quả, nên mở lại bài thì dấu tự áp dụng lại. Cắt lại hoặc xoay trang 1 thì đổi khoá, dấu cũ không áp dụng.
- Ô nhịp sai thời gian: homr ghi các giọng xen kẽ, nối bằng `<backup>`/`<forward>`. Có khi bước nhảy quá dài, hoặc nốt bị gán sai giọng, làm nửa ô rơi ra ngoài ô; ô đó dài 1,5–2 ô và mọi thứ sau đó trễ dần (Golden Hour: 11 ô, tổng trễ 16,5 phách). `repair.js` chỉ sửa ô dài hơn số chỉ nhịp: xếp lại nốt từng giọng nối tiếp nhau. Nốt tràn ra ngoài ô thì chuyển sang giọng khác cùng khuông còn chỗ; vẫn không vừa thì co tỉ lệ giọng đó. Một chuỗi nốt thiếu đúng một nốt dưới hợp âm ngân cả ô thì dồn về cuối ô, vì homr hay gộp nốt đầu chuỗi vào hợp âm. Chạy trên MusicXML từng trang trước khi gộp, nên tiếng, sheet và file lưu đều theo bản đã sửa.
- Nhiều trang: mỗi trang nhận dạng một lần; đổi thứ tự hoặc xoá chỉ gộp lại, sửa ảnh thì đọc lại trang đó. Gộp theo chỉ số part: part i của mọi trang nối vào part i.
- Thư viện tải từ CDN với phiên bản cố định: Pyodide 314.0.8, onnxruntime-web 1.31.1, OSMD 3.0.0. Sample tải từ `tonejs.github.io` (Salamander) và `nbrosowsky.github.io` (tonejs-instruments).
- Giới hạn: chưa theo D.C./D.S./Coda (model homr cũng không nhận dạng chúng); bỏ qua nốt cue. homr không đọc chữ tempo (ví dụ "♩ = 92"), pedal, hairpin cresc./dim., 8va (khai báo tay, xem trên), số ngón tay: ảnh từ homr luôn bắt đầu ở BPM 100.
- Ảnh HEIC (iPhone) không mở được trong Chrome: cần lưu thành JPEG. Điện thoại không dùng thẳng được qua địa chỉ LAN vì SharedArrayBuffer cần HTTPS hoặc localhost: chụp bằng điện thoại rồi chuyển ảnh sang máy tính.
- homr và model theo AGPL-3.0, xem `web/README.md`.

## 5. Tạo lại decoder (chỉ khi sửa `tools/make_decoder_loop.py`)

Decoder gốc còn trong commit đầu tiên:

```bash
python3 -m venv .venv
.venv/bin/pip install onnx==1.23.2 numpy==2.5.5
git show 5810c56:web/models/decoder_pytorch_model_509-2293bba14bfea47d9d28411339362af15fce4c31.onnx > /tmp/decoder.onnx
.venv/bin/python tools/make_decoder_loop.py /tmp/decoder.onnx web/models/decoder_loop.onnx
```

Các phiên bản trên lấy từ `.venv` Windows (Python 3.14.6). Python có sẵn của macOS có thể quá cũ cho chúng, nên dùng Python 3.14 cho bước này.
Đã chạy lại bước `git show` và `make_decoder_loop.py` trên Windows: kết quả trùng từng byte với `web/models/decoder_loop.onnx` (SHA-256 bắt đầu `9c78ab87`). Phần tạo `.venv` trên Mac chưa thử.

## 6. Android trên Mac

- Không có `gradlew`. Cache trên Windows cho thấy từng dùng Gradle 8.11; Android Gradle Plugin 8.7.2, JDK 17 trở lên, SDK 36, build-tools 36.1.0.
- Tạo `local.properties` với `sdk.dir=/Users/<tên>/Library/Android/sdk`.
- Nếu có Gradle 8.11: `gradle test` chạy `MusicXmlTest`, `gradle assembleDebug` tạo APK. Chưa chạy các lệnh này trong lần bàn giao.

## 7. Trạng thái

Đã kiểm tra trên Windows ngày 03/12/2026 (Chrome):

- Server chạy, engine tới "Ready", đủ 30 sample piano tải được.
- Hai ảnh (`bai1.jpg`, `bai2.webp`) đọc lần lượt (17 s và 7 s) và gộp thành một bản; đổi thứ tự trang gộp lại ngay, không đọc lại.
- Ảnh giả lập hai trang sách mở trên nền bàn: đọc nguyên ảnh thì lỗi; cắt rồi **Split in two** thì cả hai trang đọc được, sheet gộp đánh số ô nhịp liền mạch.
- Nút xoay, kéo chọn vùng cắt, Esc để huỷ đều chạy.
- `parseScore` với MusicXML tự tạo: dynamics, staccato, luyến, grace, accent, fermata, trill, hợp âm rải, tempo cho kết quả đúng.
- Phát nhạc chạy, thời gian tăng; console chỉ có cảnh báo ONNX Runtime về phân bổ node (bị hiện là error).

Chưa kiểm tra: nghe thử bằng tai (chỉ kiểm tra trong trình duyệt tự động, không có loa), ảnh chụp sách thật bằng điện thoại, build và test Android, mọi thứ trên Mac.

Mã không có TODO/FIXME và repo chưa ghi kế hoạch tính năng tiếp theo.

Việc nên làm đầu tiên trên Mac:

1. Chạy theo mục 1, xem có tới "Ready" không.
2. Chọn vài ảnh sheet (thử cả ảnh chụp sách), kiểm tra nhận dạng, phát, nút **View sheet**, **Edit**.
3. Ghi lại thời gian nhận dạng trên Mac rồi mới quyết định có đổi số luồng hay GPU/CPU.
