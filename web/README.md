# Sheet2Piano (web)

Ảnh sheet nhạc → piano. Nhận dạng chạy hoàn toàn trong trình duyệt, ảnh không gửi đi đâu.

## Chạy

Chép nguyên thư mục `web` (khoảng 160 MB) sang máy cần dùng. Cần Python 3, không cần cài thêm gói nào.

Windows:

    python serve.py

macOS (nếu máy chưa có `python3`, chạy `xcode-select --install` một lần):

    python3 serve.py

Mở http://localhost:8000. Đổi cổng: `python3 serve.py 8123`.

- Không mở trực tiếp `index.html`: trình duyệt sẽ chặn worker và model.
- Cần mạng để tải thư viện (Pyodide, ONNX Runtime Web, OpenSheetMusicDisplay) và tiếng piano từ CDN.

## Giấy phép

- homr 0.7.1 và model: AGPL-3.0 (`vendor/homr-LICENSE.txt`, mã nguồn trong `vendor/homr.zip`)
- `models/decoder_loop.onnx` là decoder của homr đã sửa cho chạy nhanh trong trình duyệt (trọng số giữ nguyên, cách sửa: `tools/make_decoder_loop.py` trong repo); `decoder_patch.py` gọi nó
- Tiếng piano: Salamander Grand Piano, Alexander Holm, CC-BY
