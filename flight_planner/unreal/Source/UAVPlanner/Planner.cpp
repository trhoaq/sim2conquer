#include "Planner.h"

#include "Blueprint/WidgetLayoutLibrary.h"
#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "Components/InputComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"
#include "DrawDebugHelpers.h"
#include "Engine/StaticMesh.h"
#include "Engine/StaticMeshActor.h"
#include "Engine/World.h"
#include "HAL/FileManager.h"
#include "HttpModule.h"
#include "InputCoreTypes.h"
#include "Interfaces/IHttpRequest.h"
#include "Interfaces/IHttpResponse.h"
#include "LidarPointCloud.h"
#include "LidarPointCloudComponent.h"
#include "LidarPointCloudShared.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/Parse.h"
#include "Misc/Paths.h"
#include "Modules/ModuleManager.h"
#include "Serialization/JsonReader.h"
#include "Serialization/JsonSerializer.h"
#include "Serialization/JsonWriter.h"

IMPLEMENT_PRIMARY_GAME_MODULE(FDefaultGameModuleImpl, UAVPlanner, "UAVPlanner");

namespace
{
TSharedPtr<FJsonObject> ParseObject(const FString& Text)
{
    TSharedPtr<FJsonObject> Value;
    FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Text), Value);
    return Value;
}

FString JsonText(const TSharedPtr<FJsonObject>& Value)
{
    FString Text;
    auto Writer = TJsonWriterFactory<>::Create(&Text);
    FJsonSerializer::Serialize(Value.ToSharedRef(), Writer);
    return Text;
}

TSharedPtr<FJsonObject> ObjectField(const TSharedPtr<FJsonObject>& Object, const FString& Name)
{
    const TSharedPtr<FJsonObject>* Field = nullptr;
    return Object && Object->TryGetObjectField(Name, Field) ? *Field : nullptr;
}

TArray<TSharedPtr<FJsonValue>> ArrayField(const TSharedPtr<FJsonObject>& Object, const FString& Name)
{
    const TArray<TSharedPtr<FJsonValue>>* Field = nullptr;
    return Object && Object->TryGetArrayField(Name, Field) ? *Field : TArray<TSharedPtr<FJsonValue>>();
}

bool ReadVector(const TArray<TSharedPtr<FJsonValue>>& Values, FVector& Point, int32 Dimensions = 3)
{
    if (Values.Num() != Dimensions) return false;
    for (int32 Index = 0; Index < Dimensions; ++Index)
    {
        if (!Values[Index]->TryGetNumber(Point[Index]) || !FMath::IsFinite(Point[Index])) return false;
    }
    return true;
}

FVector Centimeters(const FVector& LocalMeters)
{
    return FVector(LocalMeters.X, -LocalMeters.Y, LocalMeters.Z) * 100.0;
}
}

APlannerGameMode::APlannerGameMode()
{
    PlayerControllerClass = APlannerController::StaticClass();
    DefaultPawnClass = nullptr;
    HUDClass = nullptr;
    bStartPlayersAsSpectators = false;
}

APlannerController::APlannerController()
{
    PrimaryActorTick.bCanEverTick = true;
    bShowMouseCursor = true;
    bAutoManageActiveCameraTarget = false;
}

void APlannerController::BeginPlay()
{
    Super::BeginPlay();
    if (!IsLocalController()) return;

    CloudFolder = FPaths::ConvertRelativePathToFull(FPaths::Combine(FPaths::ProjectDir(), TEXT("../survey_points")));
    FParse::Value(FCommandLine::Get(), TEXT("PlannerPoints="), CloudFolder);
    FParse::Value(FCommandLine::Get(), TEXT("PlannerUrl="), BaseUrl);
    BaseUrl.RemoveFromEnd(TEXT("/"));

    Camera = GetWorld()->SpawnActor<ACameraActor>();
    Camera->GetCameraComponent()->SetFieldOfView(57.0f);
    SetViewTarget(Camera);
    Marker = GetWorld()->SpawnActor<AStaticMeshActor>();
    UStaticMeshComponent* Shape = Marker->GetStaticMeshComponent();
    Shape->SetMobility(EComponentMobility::Movable);
    Shape->SetStaticMesh(LoadObject<UStaticMesh>(nullptr, TEXT("/Engine/BasicShapes/Sphere.Sphere")));
    Shape->SetCollisionEnabled(ECollisionEnabled::NoCollision);
    Marker->SetActorScale3D(FVector(2.4, 1.4, 0.6));
    Marker->SetActorHiddenInGame(true);

    Panel = CreateWidget<UPlannerPanel>(this, UPlannerPanel::StaticClass());
    Panel->AddToViewport();
    FInputModeGameAndUI Mode;
    Mode.SetHideCursorDuringCapture(false);
    Mode.SetLockMouseToViewportBehavior(EMouseLockMode::DoNotLock);
    SetInputMode(Mode);
    LoadCloud();
    UpdateCamera();
    Request(TEXT("/api/info"), nullptr, [this](const FString& Body)
    {
        const auto Info = ParseObject(Body);
        FVector ServiceOrigin = FVector::ZeroVector;
        if (!ReadVector(ArrayField(Info, TEXT("origin_m")), ServiceOrigin) ||
            (bHasFrame && !Origin.Equals(ServiceOrigin, 0.001)))
        {
            Report(TEXT("Cloud and local service use different survey origins."));
            return;
        }
        Origin = ServiceOrigin;
        bHasFrame = true;
        if (!Project) InstallProject(ObjectField(Info, TEXT("project")));
        ListProjects();
    });
}

void APlannerController::LoadCloud()
{
    FString ManifestText;
    if (!FFileHelper::LoadFileToString(ManifestText, *FPaths::Combine(CloudFolder, TEXT("manifest.json"))))
    {
        Report(TEXT("Point bundle missing. Run prepare_points.py first."));
        return;
    }
    const auto Manifest = ParseObject(ManifestText);
    double Expected = 0;
    if (!ReadVector(ArrayField(Manifest, TEXT("origin_m")), Origin) ||
        !Manifest->TryGetNumberField(TEXT("point_count"), Expected) || Expected <= 0 || Expected > 10000000)
    {
        Report(TEXT("The point bundle manifest is invalid."));
        return;
    }
    bHasFrame = true;
    FString Source;
    if (!FFileHelper::LoadFileToString(Source, *FPaths::Combine(CloudFolder, TEXT("survey.xyz"))))
    {
        Report(TEXT("Could not read survey.xyz."));
        return;
    }
    const int32 ExpectedCount = static_cast<int32>(Expected);
    TArray<FLidarPointCloudPoint> Points;
    Points.Reserve(ExpectedCount);
    FBox SurveyBounds(ForceInit);
    const TCHAR* Cursor = *Source;
    FString Line;
    TArray<FString> Columns;
    while (FParse::Line(&Cursor, Line))
    {
        Line.ParseIntoArrayWS(Columns);
        if (Columns.IsEmpty()) continue;
        FVector Location = FVector::ZeroVector;
        int32 RGB[3] = {};
        bool bValid = Columns.Num() == 6;
        for (int32 Axis = 0; bValid && Axis < 3; ++Axis)
        {
            bValid = LexTryParseString(Location[Axis], *Columns[Axis]) && FMath::IsFinite(Location[Axis]) &&
                LexTryParseString(RGB[Axis], *Columns[Axis + 3]) && RGB[Axis] >= 0 && RGB[Axis] <= 255;
        }
        if (!bValid || Points.Num() >= ExpectedCount)
        {
            Report(TEXT("survey.xyz has unexpected data or extra points."));
            return;
        }
        const FVector Position = Centimeters(Location);
        SurveyBounds += Position;
        Points.Emplace(FVector3f(Position), FColor(RGB[0], RGB[1], RGB[2]), true, uint8(0));
    }
    if (Points.Num() != ExpectedCount)
    {
        Report(TEXT("survey.xyz point count differs from the manifest."));
        return;
    }
    ULidarPointCloud* Cloud = ULidarPointCloud::CreateFromData(Points, false);
    if (!Cloud)
    {
        Report(TEXT("The LiDAR plugin could not create a point cloud."));
        return;
    }
    CloudComponent = NewObject<ULidarPointCloudComponent>(this);
    AddInstanceComponent(CloudComponent);
    CloudComponent->SetPointCloud(Cloud);
    CloudComponent->PointSize = 1.2f;
    CloudComponent->RegisterComponent();
    // Restore the location if the plugin centered its render data internally.
    CloudComponent->SetWorldLocation(SurveyBounds.GetCenter() - CloudComponent->Bounds.Origin);
    CameraCenter = SurveyBounds.GetCenter();
    CameraDistance = 3.8 * SurveyBounds.GetExtent().GetMax();
    Report(FString::Printf(TEXT("%d RGB points loaded."), Points.Num()));
}

void APlannerController::Request(const FString& Path, const TSharedPtr<FJsonObject>& Data, FOnResponse OnSuccess)
{
    const auto Http = FHttpModule::Get().CreateRequest();
    Http->SetURL(BaseUrl + Path);
    Http->SetVerb(Data ? TEXT("POST") : TEXT("GET"));
    if (Data)
    {
        Http->SetHeader(TEXT("Content-Type"), TEXT("application/json"));
        Http->SetContentAsString(JsonText(Data));
    }
    Http->OnProcessRequestComplete().BindWeakLambda(this,
        [this, Callback = MoveTemp(OnSuccess)](FHttpRequestPtr, FHttpResponsePtr Response, bool bSucceeded)
        {
            if (!bSucceeded || !Response)
            {
                Report(TEXT("Start the local Python service, then retry."));
                return;
            }
            const FString Body = Response->GetContentAsString();
            if (Response->GetResponseCode() < 200 || Response->GetResponseCode() >= 300)
            {
                FString Message;
                const auto Error = ParseObject(Body);
                if (!Error || !Error->TryGetStringField(TEXT("error"), Message))
                    Message = FString::Printf(TEXT("HTTP %d"), Response->GetResponseCode());
                Report(Message);
                return;
            }
            Callback(Body);
        });
    if (!Http->ProcessRequest()) Report(TEXT("The local HTTP request could not start."));
}

void APlannerController::ListProjects()
{
    Request(TEXT("/api/projects"), nullptr, [this](const FString& Body)
    {
        TArray<TSharedPtr<FJsonValue>> Items;
        if (!FJsonSerializer::Deserialize(TJsonReaderFactory<>::Create(Body), Items)) return;
        TArray<FString> Labels;
        TArray<FString> Ids;
        for (const auto& Item : Items)
        {
            const auto Entry = Item->AsObject();
            if (!Entry) continue;
            const FString Id = Entry->GetStringField(TEXT("id"));
            const FString Name = Entry->GetStringField(TEXT("name"));
            Ids.Add(Id);
            Labels.Add(Name + TEXT("  [") + Id.Left(8) + TEXT("]"));
        }
        Panel->SetProjects(Labels, Ids);
    });
}

void APlannerController::OpenShared(const FString& Id)
{
    Request(TEXT("/api/projects/") + Id, nullptr, [this, Id](const FString& Body)
    {
        InstallProject(ObjectField(ParseObject(Body), TEXT("project")), Id == TEXT("example") ? FString() : Id);
    });
}

void APlannerController::SaveShared()
{
    if (!Project) return;
    const int32 CurrentRevision = Revision;
    const FString Path = ProjectId.IsEmpty() ? TEXT("/api/projects") : TEXT("/api/projects/") + ProjectId;
    Request(Path, Project, [this, CurrentRevision](const FString& Body)
    {
        const auto Response = ParseObject(Body);
        if (Response && CurrentRevision == Revision) ProjectId = Response->GetStringField(TEXT("id"));
        Report(TEXT("Saved to shared projects."));
        ListProjects();
    });
}

void APlannerController::OpenJson(const FString& Path)
{
    FString Source;
    const FString FullPath = FPaths::ConvertRelativePathToFull(FPaths::ProjectDir(), Path.TrimStartAndEnd());
    if (!FFileHelper::LoadFileToString(Source, *FullPath))
    {
        Report(TEXT("Could not read the JSON file."));
        return;
    }
    const auto Value = ParseObject(Source);
    if (!Value)
    {
        Report(TEXT("The JSON file is invalid."));
        return;
    }
    Request(TEXT("/api/normalize"), Value, [this](const FString& Body) { InstallProject(ParseObject(Body)); });
}

void APlannerController::SaveJson()
{
    if (Project) Request(TEXT("/api/normalize"), Project, [this](const FString& Body) { WriteExport(TEXT("project.json"), Body); });
}

void APlannerController::SaveCsv()
{
    if (Project) Request(TEXT("/api/waypoints.csv"), Project, [this](const FString& Body) { WriteExport(TEXT("waypoints.csv"), Body); });
}

void APlannerController::WriteExport(const FString& Filename, const FString& Contents)
{
    const FString Directory = FPaths::Combine(FPaths::ProjectSavedDir(), TEXT("Planner"));
    IFileManager::Get().MakeDirectory(*Directory, true);
    const FString Path = FPaths::ConvertRelativePathToFull(FPaths::Combine(Directory, Filename));
    const FString Pending = Path + TEXT(".tmp");
    if (FFileHelper::SaveStringToFile(Contents, *Pending, FFileHelper::EEncodingOptions::ForceUTF8WithoutBOM)
        && IFileManager::Get().Move(*Path, *Pending, true))
        Report(TEXT("Saved ") + Path);
    else Report(TEXT("Could not write ") + Path);
}

void APlannerController::InstallProject(const TSharedPtr<FJsonObject>& Value, const FString& Id)
{
    if (!ObjectField(Value, TEXT("route")))
    {
        Report(TEXT("The project response is invalid."));
        return;
    }
    Project = Value;
    ProjectId = Id;
    bPlacing = false;
    Selected = INDEX_NONE;
    Waypoints.Reset();
    for (const auto& Entry : ArrayField(GetRoute(), TEXT("waypoints")))
    {
        FVector Point = FVector::ZeroVector;
        if (ReadVector(Entry->AsArray(), Point)) Waypoints.Add(Point);
    }
    Changed();
    Panel->RefreshProject();
    Report(TEXT("Open project: ") + Project->GetStringField(TEXT("name")));
}

TSharedPtr<FJsonObject> APlannerController::GetRoute() const { return ObjectField(Project, TEXT("route")); }

FVector APlannerController::ToUnreal(const FVector& ProjectPoint) const { return Centimeters(ProjectPoint - Origin); }
FVector APlannerController::ToProject(const FVector& UnrealPoint) const
{
    return Origin + FVector(UnrealPoint.X, -UnrealPoint.Y, UnrealPoint.Z) / 100.0;
}

void APlannerController::Report(const FString& Text)
{
    if (Panel) Panel->Report(Text);
    UE_LOG(LogTemp, Display, TEXT("UAVPlanner: %s"), *Text);
}

void APlannerController::Changed()
{
    ++Revision;
    Results.Reset();
    StopRoute();
    Panel->ShowChecks(TEXT("Check the route to update segment results."));
}

void APlannerController::SyncWaypoints()
{
    TArray<TSharedPtr<FJsonValue>> Values;
    for (const FVector& Point : Waypoints)
    {
        TArray<TSharedPtr<FJsonValue>> Coordinates;
        for (int32 Axis = 0; Axis < 3; ++Axis) Coordinates.Add(MakeShared<FJsonValueNumber>(Point[Axis]));
        Values.Add(MakeShared<FJsonValueArray>(MoveTemp(Coordinates)));
    }
    GetRoute()->SetArrayField(TEXT("waypoints"), MoveTemp(Values));
    Changed();
    Panel->RefreshWaypoints();
}

void APlannerController::TogglePlacement()
{
    if (!Project || !bHasFrame) return;
    FString Corridor;
    if (!GetRoute()->TryGetStringField(TEXT("corridor_id"), Corridor))
    {
        Report(TEXT("Select a corridor first."));
        return;
    }
    bPlacing = !bPlacing;
    Report(bPlacing ? TEXT("Click the map to add XY at the Z entered in the panel.") : TEXT("Waypoint placement off."));
}

void APlannerController::SelectWaypoint(int32 Index) { Selected = Index; }

void APlannerController::WriteWaypoint(const FVector& ProjectPoint)
{
    if (!Project) return;
    if (Waypoints.IsValidIndex(Selected)) Waypoints[Selected] = ProjectPoint;
    else Selected = Waypoints.Add(ProjectPoint);
    SyncWaypoints();
}

void APlannerController::RemoveWaypoint()
{
    if (!Waypoints.IsValidIndex(Selected)) return;
    Waypoints.RemoveAt(Selected);
    Selected = INDEX_NONE;
    SyncWaypoints();
}

void APlannerController::MoveWaypoint(int32 Offset)
{
    if (!Waypoints.IsValidIndex(Selected) || !Waypoints.IsValidIndex(Selected + Offset)) return;
    Waypoints.Swap(Selected, Selected + Offset);
    Selected += Offset;
    SyncWaypoints();
}

void APlannerController::SelectCorridor(const FString& Id)
{
    if (!Project) return;
    if (Id.IsEmpty()) GetRoute()->SetField(TEXT("corridor_id"), MakeShared<FJsonValueNull>());
    else GetRoute()->SetStringField(TEXT("corridor_id"), Id);
    Changed();
}

void APlannerController::SetSettings(const FString& Name, double Speed, double Clearance)
{
    if (!Project) return;
    Project->SetStringField(TEXT("name"), Name);
    const auto Route = GetRoute();
    if (Route->GetNumberField(TEXT("speed_mps")) != Speed || Route->GetNumberField(TEXT("clearance_m")) != Clearance)
    {
        Route->SetNumberField(TEXT("speed_mps"), Speed);
        Route->SetNumberField(TEXT("clearance_m"), Clearance);
        Changed();
    }
}

void APlannerController::CheckRoute()
{
    if (!Project) return;
    const int32 CurrentRevision = Revision;
    Request(TEXT("/api/check"), Project, [this, CurrentRevision](const FString& Body)
    {
        if (CurrentRevision != Revision) return;
        Results = ParseObject(Body);
        if (!Results) return;
        FString Summary = FString::Printf(TEXT("%.2f m   /   %.2f s"), Results->GetNumberField(TEXT("length_m")),
            Results->GetNumberField(TEXT("duration_s")));
        for (const auto& Value : ArrayField(Results, TEXT("segments")))
        {
            const auto Segment = Value->AsObject();
            Summary += FString::Printf(TEXT("\n%d → %d | Corridor: %s | Hit: %s | Unknown: %s"),
                static_cast<int32>(Segment->GetNumberField(TEXT("from"))), static_cast<int32>(Segment->GetNumberField(TEXT("to"))),
                Segment->GetBoolField(TEXT("outside_corridor")) ? TEXT("outside") : TEXT("inside"),
                Segment->GetBoolField(TEXT("occupied")) ? TEXT("yes") : TEXT("—"),
                Segment->GetBoolField(TEXT("unknown")) ? TEXT("yes") : TEXT("—"));
        }
        Panel->ShowChecks(Summary);
        Report(TEXT("Route checked by the shared service."));
    });
}

void APlannerController::SetupInputComponent()
{
    Super::SetupInputComponent();
    InputComponent->BindKey(EKeys::MouseScrollUp, IE_Pressed, this, &APlannerController::ZoomIn);
    InputComponent->BindKey(EKeys::MouseScrollDown, IE_Pressed, this, &APlannerController::ZoomOut);
}

void APlannerController::ZoomIn() { CameraDistance = FMath::Clamp(CameraDistance * 0.85, 400.0, 200000.0); }
void APlannerController::ZoomOut() { CameraDistance = FMath::Clamp(CameraDistance / 0.85, 400.0, 200000.0); }

void APlannerController::SetPointSize(float Value)
{
    if (CloudComponent)
    {
        CloudComponent->PointSize = 0.4f + Value * 3.0f;
        CloudComponent->MarkRenderStateDirty();
    }
}

void APlannerController::SetOblique(bool bValue) { bOblique = bValue; UpdateCamera(); }

void APlannerController::UpdateCamera()
{
    if (!Camera) return;
    if (bPlaying)
    {
        FVector Back = DroneHeading.GetSafeNormal2D();
        if (Back.IsNearlyZero()) Back = FVector::ForwardVector;
        const FVector Eye = DroneLocation - Back * 2200.0 + FVector(0, 0, 1000);
        Camera->SetActorLocationAndRotation(Eye, (DroneLocation - Eye).Rotation());
    }
    else if (bOblique)
    {
        const FVector Offset = FVector(-0.55, 0.65, 0.85).GetSafeNormal() * CameraDistance;
        Camera->SetActorLocationAndRotation(CameraCenter + Offset, (-Offset).Rotation());
    }
    else Camera->SetActorLocationAndRotation(CameraCenter + FVector(0, 0, CameraDistance), FRotator(-90, -90, 0));
}

void APlannerController::PlayRoute()
{
    LegLengths.Reset();
    TotalLength = 0;
    for (int32 Index = 1; Index < Waypoints.Num(); ++Index)
    {
        const double Length = FVector::Dist(Waypoints[Index - 1], Waypoints[Index]);
        LegLengths.Add(Length);
        TotalLength += Length;
    }
    if (!bHasFrame || TotalLength <= UE_DOUBLE_SMALL_NUMBER)
    {
        Report(TEXT("At least two distinct waypoints are required."));
        return;
    }
    bPlacing = false;
    Travel = 0;
    DroneLocation = ToUnreal(Waypoints[0]);
    Marker->SetActorLocation(DroneLocation);
    Marker->SetActorHiddenInGame(false);
    bPlaying = true;
    Report(TEXT("Simulation started."));
}

void APlannerController::StopRoute()
{
    bPlaying = false;
    if (Marker) Marker->SetActorHiddenInGame(true);
}

void APlannerController::UpdatePlayback(float DeltaTime)
{
    Travel = FMath::Min(Travel + DeltaTime * GetRoute()->GetNumberField(TEXT("speed_mps")), TotalLength);
    double Remaining = Travel;
    for (int32 Index = 0; Index < LegLengths.Num(); ++Index)
    {
        const double Length = LegLengths[Index];
        if (Length > 0 && Remaining <= Length + UE_DOUBLE_SMALL_NUMBER)
        {
            const FVector Start = ToUnreal(Waypoints[Index]);
            const FVector End = ToUnreal(Waypoints[Index + 1]);
            DroneLocation = FMath::Lerp(Start, End, FMath::Clamp(Remaining / Length, 0.0, 1.0));
            DroneHeading = (End - Start).GetSafeNormal();
            Marker->SetActorLocationAndRotation(DroneLocation, DroneHeading.Rotation());
            break;
        }
        Remaining -= Length;
    }
    if (Travel >= TotalLength)
    {
        bPlaying = false;
        CameraCenter = DroneLocation;
        Report(FString::Printf(TEXT("Simulation finished: %.2f m."), TotalLength));
    }
}

void APlannerController::DrawPlan() const
{
    FString CurrentCorridor;
    GetRoute()->TryGetStringField(TEXT("corridor_id"), CurrentCorridor);
    for (const auto& Item : ArrayField(Project, TEXT("corridors")))
    {
        const auto Corridor = Item->AsObject();
        if (!Corridor->GetBoolField(TEXT("visible"))) continue;
        const FColor Color = Corridor->GetStringField(TEXT("id")) == CurrentCorridor ? FColor(87, 223, 183) : FColor(99, 139, 255);
        const double Floor = Corridor->GetNumberField(TEXT("floor_m"));
        const double Ceiling = Corridor->GetNumberField(TEXT("ceiling_m"));
        const double Radius = Corridor->GetNumberField(TEXT("width_m")) / 2;
        const auto Centerline = ArrayField(Corridor, TEXT("centerline"));
        for (int32 I = 1; I < Centerline.Num(); ++I)
        {
            FVector A = FVector::ZeroVector, B = FVector::ZeroVector;
            if (!ReadVector(Centerline[I - 1]->AsArray(), A, 2) || !ReadVector(Centerline[I]->AsArray(), B, 2)) continue;
            const double Angle = FMath::Atan2(B.Y - A.Y, B.X - A.X);
            TArray<FVector> Polygon;
            for (int32 Side = 0; Side < 2; ++Side)
            {
                const FVector Pivot = Side == 0 ? B : A;
                for (int32 Step = 0; Step <= 10; ++Step)
                {
                    const double Theta = Angle + (Side == 0 ? -0.5 : 0.5) * PI + Step * PI / 10;
                    Polygon.Emplace(Pivot.X + Radius * FMath::Cos(Theta), Pivot.Y + Radius * FMath::Sin(Theta), Ceiling);
                }
            }
            for (int32 Edge = 0; Edge < Polygon.Num(); ++Edge)
            {
                const FVector P = Polygon[Edge], Q = Polygon[(Edge + 1) % Polygon.Num()];
                DrawDebugLine(GetWorld(), ToUnreal(P), ToUnreal(Q), Color, false, 0, 0, 14);
                if (bOblique || bPlaying)
                {
                    DrawDebugLine(GetWorld(), ToUnreal(FVector(P.X, P.Y, Floor)), ToUnreal(FVector(Q.X, Q.Y, Floor)), Color, false, 0, 0, 8);
                    if (Edge == 0 || Edge == 10 || Edge == 11 || Edge == 21)
                        DrawDebugLine(GetWorld(), ToUnreal(P), ToUnreal(FVector(P.X, P.Y, Floor)), Color, false, 0, 0, 8);
                }
            }
        }
    }
    const auto Segments = ArrayField(Results, TEXT("segments"));
    for (int32 I = 0; I < Waypoints.Num(); ++I)
    {
        const FVector P = ToUnreal(Waypoints[I]);
        DrawDebugSphere(GetWorld(), P, I == Selected ? 160.0f : 100.0f, 12, I == Selected ? FColor::Cyan : FColor::Yellow, false, 0, 0, 18);
        if (I == 0) continue;
        FColor Color(255, 231, 170);
        if (Segments.IsValidIndex(I - 1))
        {
            const auto Segment = Segments[I - 1]->AsObject();
            if (Segment->GetBoolField(TEXT("occupied"))) Color = FColor(255, 129, 119);
            else if (Segment->GetBoolField(TEXT("outside_corridor"))) Color = FColor(203, 164, 255);
            else if (Segment->GetBoolField(TEXT("unknown"))) Color = FColor(251, 196, 120);
        }
        DrawDebugLine(GetWorld(), ToUnreal(Waypoints[I - 1]), P, Color, false, 0, 0, 24);
    }
}

void APlannerController::PlayerTick(float DeltaTime)
{
    Super::PlayerTick(DeltaTime);
    if (!Panel || !Camera) return;
    float MouseX = 0, MouseY = 0;
    const bool bOverMap = UWidgetLayoutLibrary::GetMousePositionScaledByDPI(this, MouseX, MouseY) && MouseX > UPlannerPanel::PanelRight;
    if (!bPlaying && bOverMap && IsInputKeyDown(EKeys::RightMouseButton))
    {
        float DX = 0, DY = 0;
        GetInputMouseDelta(DX, DY);
        const FVector Right = Camera->GetActorRightVector().GetSafeNormal2D();
        const FVector Up = FVector::CrossProduct(Right, FVector::UpVector);
        CameraCenter += (-Right * DX + Up * DY) * CameraDistance * 0.0014;
    }
    if (bOverMap && bPlacing && WasInputKeyJustPressed(EKeys::LeftMouseButton))
    {
        FVector Start, Direction;
        double Altitude = 0;
        if (!Panel->ReadAltitude(Altitude)) Report(TEXT("Enter a numeric Z before placing a waypoint."));
        else if (DeprojectMousePositionToWorld(Start, Direction) && !FMath::IsNearlyZero(Direction.Z))
        {
            const double T = ((Altitude - Origin.Z) * 100 - Start.Z) / Direction.Z;
            if (T >= 0)
            {
                Selected = INDEX_NONE;
                WriteWaypoint(ToProject(Start + Direction * T));
            }
        }
    }
    if (bPlaying) UpdatePlayback(DeltaTime);
    UpdateCamera();
    if (Project && bHasFrame) DrawPlan();
}
