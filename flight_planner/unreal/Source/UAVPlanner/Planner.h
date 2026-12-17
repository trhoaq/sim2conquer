#pragma once

#include "CoreMinimal.h"
#include "Blueprint/UserWidget.h"
#include "Components/ComboBoxString.h"
#include "GameFramework/GameModeBase.h"
#include "GameFramework/PlayerController.h"
#include "Planner.generated.h"

class ACameraActor;
class APlannerController;
class AStaticMeshActor;
class FJsonObject;
class UBorder;
class UEditableTextBox;
class UHorizontalBox;
class ULidarPointCloudComponent;
class UTextBlock;
class UVerticalBox;

UCLASS()
class UPlannerPanel : public UUserWidget
{
    GENERATED_BODY()

public:
    virtual TSharedRef<SWidget> RebuildWidget() override;
    void RefreshProject();
    void RefreshWaypoints();
    void SetProjects(const TArray<FString>& Labels, const TArray<FString>& Ids);
    void Report(const FString& Text);
    void ShowChecks(const FString& Text);
    bool ReadWaypoint(FVector& Point) const;
    bool ReadAltitude(double& Altitude) const;
    static constexpr float PanelRight = 472.0f;

private:
    UTextBlock* AddText(const FString& Text, int32 Size = 11);
    UHorizontalBox* AddRow();
    UEditableTextBox* AddField(UHorizontalBox* Row, const FString& Hint, const FString& Value);
    void AddButton(UHorizontalBox* Row, const FString& Caption, FName Callback);
    APlannerController* Controller() const;
    bool ReadSettings() const;

    UFUNCTION() void OpenShared();
    UFUNCTION() void ListShared();
    UFUNCTION() void SaveShared();
    UFUNCTION() void OpenJson();
    UFUNCTION() void SaveJson();
    UFUNCTION() void SaveCsv();
    UFUNCTION() void CheckRoute();
    UFUNCTION() void PlayRoute();
    UFUNCTION() void StopRoute();
    UFUNCTION() void TopView();
    UFUNCTION() void ObliqueView();
    UFUNCTION() void PlaceWaypoint();
    UFUNCTION() void UpdateWaypoint();
    UFUNCTION() void RemoveWaypoint();
    UFUNCTION() void Earlier();
    UFUNCTION() void Later();
    UFUNCTION() void PointSizeChanged(float Value);
    UFUNCTION() void WaypointSelected(FString Value, ESelectInfo::Type Reason);
    UFUNCTION() void CorridorSelected(FString Value, ESelectInfo::Type Reason);

    UPROPERTY() TObjectPtr<UVerticalBox> Body;
    UPROPERTY() TObjectPtr<UEditableTextBox> ProjectName;
    UPROPERTY() TObjectPtr<UEditableTextBox> JsonPath;
    UPROPERTY() TObjectPtr<UEditableTextBox> X;
    UPROPERTY() TObjectPtr<UEditableTextBox> Y;
    UPROPERTY() TObjectPtr<UEditableTextBox> Z;
    UPROPERTY() TObjectPtr<UEditableTextBox> Speed;
    UPROPERTY() TObjectPtr<UEditableTextBox> Clearance;
    UPROPERTY() TObjectPtr<UComboBoxString> Projects;
    UPROPERTY() TObjectPtr<UComboBoxString> Corridors;
    UPROPERTY() TObjectPtr<UComboBoxString> WaypointList;
    UPROPERTY() TObjectPtr<UTextBlock> Status;
    UPROPERTY() TObjectPtr<UTextBlock> Checks;
    TArray<FString> ProjectIds;
    TArray<FString> CorridorIds;
    bool bRefreshing = false;
};

UCLASS()
class APlannerController : public APlayerController
{
    GENERATED_BODY()

public:
    APlannerController();
    virtual void BeginPlay() override;
    virtual void PlayerTick(float DeltaTime) override;
    virtual void SetupInputComponent() override;

    void ListProjects();
    void OpenShared(const FString& Id);
    void SaveShared();
    void OpenJson(const FString& Path);
    void SaveJson();
    void SaveCsv();
    void CheckRoute();
    void PlayRoute();
    void StopRoute();
    void SetOblique(bool bValue);
    void SetPointSize(float Value);
    void TogglePlacement();
    void SelectWaypoint(int32 Index);
    void WriteWaypoint(const FVector& WorldPoint);
    void RemoveWaypoint();
    void MoveWaypoint(int32 Offset);
    void SelectCorridor(const FString& Id);
    void SetSettings(const FString& Name, double Speed, double Clearance);
    TSharedPtr<FJsonObject> GetProject() const { return Project; }
    TSharedPtr<FJsonObject> GetRoute() const;
    const TArray<FVector>& GetWaypoints() const { return Waypoints; }
    int32 GetSelected() const { return Selected; }

private:
    using FOnResponse = TFunction<void(const FString&)>;
    void Request(const FString& Path, const TSharedPtr<FJsonObject>& Data, FOnResponse OnSuccess);
    void InstallProject(const TSharedPtr<FJsonObject>& Value, const FString& Id = FString());
    void LoadCloud();
    void SyncWaypoints();
    void Changed();
    void Report(const FString& Text);
    void WriteExport(const FString& Filename, const FString& Contents);
    void UpdateCamera();
    void UpdatePlayback(float DeltaTime);
    void DrawPlan() const;
    void ZoomIn();
    void ZoomOut();
    FVector ToUnreal(const FVector& ProjectPoint) const;
    FVector ToProject(const FVector& UnrealPoint) const;

    UPROPERTY() TObjectPtr<UPlannerPanel> Panel;
    UPROPERTY() TObjectPtr<ACameraActor> Camera;
    UPROPERTY() TObjectPtr<AStaticMeshActor> Marker;
    UPROPERTY() TObjectPtr<ULidarPointCloudComponent> CloudComponent;
    TSharedPtr<FJsonObject> Project;
    TSharedPtr<FJsonObject> Results;
    TArray<FVector> Waypoints;
    TArray<double> LegLengths;
    FString BaseUrl = TEXT("http://127.0.0.1:8765");
    FString ProjectId;
    FString CloudFolder;
    FVector Origin = FVector::ZeroVector;
    FVector CameraCenter = FVector::ZeroVector;
    FVector DroneLocation = FVector::ZeroVector;
    FVector DroneHeading = FVector::ForwardVector;
    double CameraDistance = 42000;
    double Travel = 0;
    double TotalLength = 0;
    int32 Selected = INDEX_NONE;
    int32 Revision = 0;
    bool bHasFrame = false;
    bool bOblique = false;
    bool bPlacing = false;
    bool bPlaying = false;
};

UCLASS()
class APlannerGameMode : public AGameModeBase
{
    GENERATED_BODY()
public:
    APlannerGameMode();
};
