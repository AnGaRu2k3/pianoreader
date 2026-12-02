# Bàn giao: làm tiếp trên máy Mac

Cập nhật 02/12/2026, trên Windows 11. Mã nguồn tương ứng commit `ff5c2f1` (nhánh `main`).

## 1. Chạy trên Mac

Cần git, Python 3, có mạng. Bản clone chiếm khoảng 320 MB (model nằm thẳng trong git, không dùng LFS).

```bash
git clone https://github.com/AnGaRu2k3/pianoreader.git sheet2piano
cd sheet2piano
python3 web/serve.py 8123
```

Mở http://localhost:8123, đợi "Sẵn sàng", bấm **Chọn ảnh**, nhận dạng xong thì bấm **Phát** (hoặc phím cách).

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

Luồng web: ảnh → homr (Python chạy trong trình duyệt) → MusicXML → danh sách nốt → phát và vẽ nốt rơi.

| File | Việc |
|---|---|
| `web/serve.py` | Server tĩnh, thêm header COOP/COEP |
| `web/index.html`, `web/app.js` | Giao diện, điều phối worker, hiện sheet bằng OpenSheetMusicDisplay |
| `web/omr-worker.js` | Chạy Pyodide và homr 0.7.1 (`vendor/homr.zip`) |
| `web/ort_shim.py` | Giả lập `onnxruntime` cho homr, chuyển lệnh sang `ort-worker.js` |
| `web/ort-worker.js` | Chạy model ONNX bằng onnxruntime-web |
| `web/decoder_patch.py` | Thay vòng giải mã của homr bằng một lần gọi `decoder_loop.onnx` |
| `web/score.js` | MusicXML → nốt (bản port của `MusicXmlParser.java`) |
| `web/player.js` | Phát tiếng piano Salamander |
| `web/roll.js` | Nốt rơi, bàn phím 88 phím, hiệu ứng |
| `web/models/` | Model segnet, encoder, decoder_loop |
| `tools/make_decoder_loop.py` | Tạo lại `decoder_loop.onnx` từ decoder gốc |
| `app/` | App Android Java: mở MusicXML/MXL rồi phát; chưa có nhận dạng ảnh |

## 4. Điều cần nhớ khi sửa

- Segnet và encoder chạy WebGPU (không có thì về CPU). Decoder cố ý chạy CPU: ghi chú trong mã là GPU chậm hơn khoảng 6 lần.
- Giới hạn 4 luồng là cố ý: 8 luồng bị nghẽn khi máy bận (ghi chú trong `ort-worker.js`). Các số này đo trên Windows, Mac có thể khác.
- Worker Python bị chặn bằng `Atomics.wait` khi chờ model; dữ liệu trả về qua SharedArrayBuffer theo khối 8 MB.
- `score.js` và `MusicXmlParser.java` cùng logic: sửa một bên thì xem bên kia.
- Thư viện tải từ CDN với phiên bản cố định: Pyodide 314.0.8, onnxruntime-web 1.31.1, OSMD 3.0.0. Tiếng piano tải từ `tonejs.github.io`.
- Giới hạn đã ghi trong mã: chưa theo D.C./D.S./Coda; bỏ qua nốt hoa mỹ (grace) và nốt cue. Tempo trong MusicXML không được đọc, BPM mặc định 100.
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

Đã kiểm tra trên Windows ngày 02/12/2026:

- Server chạy, trang load, `crossOriginIsolated` bật, engine nạp xong tới "Sẵn sàng".
- Console chỉ có cảnh báo ONNX Runtime về phân bổ node (bị hiện là error), không chặn khởi động.

Chưa kiểm tra trong lần này: nhận dạng một ảnh từ đầu tới cuối, phát nhạc, build và test Android, mọi thứ trên Mac.

Mã không có TODO/FIXME và repo chưa ghi kế hoạch tính năng tiếp theo.

Việc nên làm đầu tiên trên Mac:

1. Chạy theo mục 1, xem có tới "Sẵn sàng" không.
2. Chọn một ảnh sheet, kiểm tra nhận dạng, phát, nút **Xem sheet**.
3. Ghi lại thời gian nhận dạng trên Mac rồi mới quyết định có đổi số luồng hay GPU/CPU.
