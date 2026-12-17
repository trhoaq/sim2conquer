# UAV UTC — thiết kế và mô phỏng tuyến bay

Web 3D và UE5 hiển thị cùng **1.519.101 điểm RGB** từ `drone_grid_50cm/drone_obstacles_50cm.ply`. Dịch vụ Python kiểm tra đoạn tuyến trên `drone_grid_50cm/drone_grid_50cm.npz`. Các ô chưa quan sát vẫn được báo riêng. Bộ lưới hiện tại có 0 ô được xác nhận trống. Cao độ lấy theo bản quét và cần xác minh mốc trước khi dùng cho bay thật.

## Chạy Web 3D

Từ thư mục làm việc chính trên Windows, dùng môi trường Python/NumPy hiện có và Node.js.

```powershell
Set-Location .\flight_planner
npm.cmd ci --cache .npm-cache
..\.venv-voxel\Scripts\python.exe server.py
```

Mở [Web 3D trên máy này](http://127.0.0.1:8765). Chọn **Mẫu nghiệm thu Plan B** trong danh sách dự án, bấm **Mở**, rồi bấm **Kiểm tra tuyến** hoặc **Mô phỏng**. Khi thiết kế tuyến mới, tạo hành lang và bấm **Áp dụng** trước khi chuyển sang waypoint. Trong thẻ waypoint, nhập Z và bật **Đặt trên bản đồ**. Tắt công cụ đặt điểm để kéo waypoint đã có hoặc di chuyển góc nhìn.

`survey_points/` chứa 134 tile PLY 25 m, manifest có gốc tọa độ và `survey.xyz` dùng trong Unreal. Nếu sao chép mã nguồn sang máy khác, mang theo cả `survey_points/` và `drone_grid_50cm/` hoặc tạo lại bộ điểm từ nguồn PLY và lưới. Chọn đường dẫn đầu ra mới nếu cần chuẩn bị lại dữ liệu khi thư mục cũ còn tồn tại.

```powershell
..\.venv-voxel\Scripts\python.exe prepare_points.py
```

## Chạy UE5

1. Giữ dịch vụ Python chạy. Mở `unreal/UAVPlanner.uproject` trong **UE 5.8** trên Windows với bộ công cụ build C++ của Unreal. Nếu Editor hỏi build module `UAVPlanner`, chọn build. Plugin LiDAR Point Cloud Support được bật trong project.
2. Trong **Output Log**, chọn chế độ **Cmd** và chạy dòng dưới đây từ Editor. Script tạo và mở level `/Game/Maps/Planner`. Các lần sau có thể mở level đó từ Content Browser.

   ```text
   py "D:/dataset/utc/UAV UTC/flight_planner/unreal/Content/Python/create_planner_level.py"
   ```

3. Bấm **Play**. Level đọc `survey_points/survey.xyz` và dựng point cloud bằng plugin LiDAR với RGB từ tệp. Khâu nạp dữ liệu có thể mất vài giây. Nếu cần dùng máy khác, giữ bố cục thư mục hoặc truyền `-PlannerPoints="đường dẫn tới thư mục survey_points"` khi mở Editor.
4. Chọn **Mẫu nghiệm thu Plan B** rồi **Open**. Cũng có thể điền đường dẫn JSON đã xuất từ Web và bấm **Open JSON**. **Apply XYZ** cập nhật waypoint đang chọn, hoặc thêm mới khi chọn **New waypoint**. **Place on map** dùng Z đang nhập rồi lấy XY khi bấm trên bản đồ. Dùng **Check route** để lấy kết quả và **Play** để theo dõi drone mô phỏng. **Save shared** lưu về danh sách chung. **Export JSON** và **Export CSV** ghi vào `unreal/Saved/Planner/`.

## Kết quả mẫu

| Đoạn | Vượt hành lang | Chạm ô có điểm đo | Chưa quan sát |
| --- | --- | --- | --- |
| 1 → 2 | Không | Không | Có |
| 2 → 3 | Không | Không | Có |
| 3 → 4 | Không | Có | Có |

Tổng chiều dài mẫu là **113,69 m**, thời gian dự kiến **14,21 s** ở **8 m/s**. Waypoint là checkpoint; giữa hai checkpoint drone bay theo đường tâm hành lang nên đoạn 1 → 2 bám hành lang chữ U dài 60 m. Waypoint 4 trùng tâm một ô có điểm đo. Dùng waypoint này đối chiếu vị trí với point cloud trên cả hai giao diện. Sai số quy đổi kỳ vọng tối đa 1 cm. Có thể nhìn từ trên và từ góc 3D để đối chiếu cả mặt bằng và cao độ.

## Tọa độ và lưu dự án

JSON phiên bản 1 lưu XY theo EPSG:5897 và Z theo bản quét, đơn vị mét. Tile Web và XYZ lưu phần chênh so với gốc trong manifest. Trục cục bộ của UE5 là `(đông, -bắc, lên)` theo centimet. Dự án lưu trong `projects/` và được chia sẻ bởi hai giao diện. Tuyến mẫu được sao chép thành dự án mới khi lưu. Nếu mở lại trên giao diện còn lại sau khi sửa, chọn **Mở** để tải bản lưu gần nhất.

API của dịch vụ chỉ lắng nghe trên loopback. `GET /api/info` trả gốc và thông tin lưới. `GET /api/projects` và `GET /api/projects/{id}` mở danh sách và dự án. `POST /api/projects` tạo bản lưu, `POST /api/projects/{id}` cập nhật bản lưu, `POST /api/normalize` kiểm tra JSON, `POST /api/check` trả kết quả từng đoạn và `POST /api/waypoints.csv` trả CSV.
