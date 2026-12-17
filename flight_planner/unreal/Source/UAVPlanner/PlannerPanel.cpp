#include "Planner.h"

#include "Blueprint/WidgetTree.h"
#include "Components/Border.h"
#include "Components/Button.h"
#include "Components/CanvasPanel.h"
#include "Components/CanvasPanelSlot.h"
#include "Components/EditableTextBox.h"
#include "Components/HorizontalBox.h"
#include "Components/HorizontalBoxSlot.h"
#include "Components/ScrollBox.h"
#include "Components/Slider.h"
#include "Components/TextBlock.h"
#include "Components/VerticalBox.h"
#include "Components/VerticalBoxSlot.h"
#include "Dom/JsonObject.h"
#include "Dom/JsonValue.h"

namespace
{
FText Text(const FString& Value) { return FText::FromString(Value); }

bool ReadNumber(const UEditableTextBox* Box, double& Value)
{
    const FString Source = Box->GetText().ToString().TrimStartAndEnd();
    const TCHAR* Start = *Source;
    TCHAR* End = nullptr;
    Value = FCString::Strtod(Start, &End);
    return End && End != Start && *End == 0 && FMath::IsFinite(Value) && FMath::Abs(Value) <= 1e8;
}

FText Decimal(double Value) { return Text(FString::Printf(TEXT("%.15g"), Value)); }
}

TSharedRef<SWidget> UPlannerPanel::RebuildWidget()
{
    if (WidgetTree && !WidgetTree->RootWidget)
    {
        UCanvasPanel* Canvas = WidgetTree->ConstructWidget<UCanvasPanel>();
        WidgetTree->RootWidget = Canvas;
        UBorder* Surface = WidgetTree->ConstructWidget<UBorder>();
        Surface->SetPadding(FMargin(12));
        Surface->SetBrushColor(FLinearColor(0.018f, 0.035f, 0.05f, 0.94f));
        UCanvasPanelSlot* Dock = Canvas->AddChildToCanvas(Surface);
        Dock->SetAnchors(FAnchors(0, 0, 0, 1));
        Dock->SetOffsets(FMargin(12, 12, PanelRight - 24, 12));
        UScrollBox* Scroll = WidgetTree->ConstructWidget<UScrollBox>();
        Surface->AddChild(Scroll);
        Body = WidgetTree->ConstructWidget<UVerticalBox>();
        Scroll->AddChild(Body);

        AddText(TEXT("UAV UTC  /  Route simulator"), 21);
        Status = AddText(TEXT("Loading point cloud and local service…"));
        Status->SetColorAndOpacity(FSlateColor(FLinearColor(0.39f, 0.86f, 0.72f)));
        AddText(TEXT("Shared projects"), 14);
        Projects = WidgetTree->ConstructWidget<UComboBoxString>();
        Body->AddChildToVerticalBox(Projects)->SetPadding(FMargin(0, 2, 0, 4));
        UHorizontalBox* Row = AddRow();
        AddButton(Row, TEXT("Open"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, OpenShared));
        AddButton(Row, TEXT("Refresh"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, ListShared));
        AddButton(Row, TEXT("Save shared"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, SaveShared));
        AddText(TEXT("JSON file path"));
        JsonPath = AddField(AddRow(), TEXT("Path to a Web project"), TEXT("../example.json"));
        Row = AddRow();
        AddButton(Row, TEXT("Open JSON"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, OpenJson));
        AddButton(Row, TEXT("Export JSON"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, SaveJson));
        AddButton(Row, TEXT("Export CSV"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, SaveCsv));

        AddText(TEXT("Route and waypoint"), 14);
        ProjectName = AddField(AddRow(), TEXT("Project name"), TEXT(""));
        Corridors = WidgetTree->ConstructWidget<UComboBoxString>();
        Corridors->OnSelectionChanged.AddDynamic(this, &UPlannerPanel::CorridorSelected);
        Body->AddChildToVerticalBox(Corridors)->SetPadding(FMargin(0, 3, 0, 3));
        AddText(TEXT("Speed (m/s)                                        Clearance (m)"));
        Row = AddRow();
        Speed = AddField(Row, TEXT("Speed"), TEXT("5"));
        Clearance = AddField(Row, TEXT("Clearance"), TEXT("0.5"));
        WaypointList = WidgetTree->ConstructWidget<UComboBoxString>();
        WaypointList->OnSelectionChanged.AddDynamic(this, &UPlannerPanel::WaypointSelected);
        Body->AddChildToVerticalBox(WaypointList)->SetPadding(FMargin(0, 4));
        AddText(TEXT("X (m)                        Y (m)                         Z (m)"));
        Row = AddRow();
        X = AddField(Row, TEXT("X"), TEXT(""));
        Y = AddField(Row, TEXT("Y"), TEXT(""));
        Z = AddField(Row, TEXT("Z"), TEXT("30"));
        Row = AddRow();
        AddButton(Row, TEXT("Place on map"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, PlaceWaypoint));
        AddButton(Row, TEXT("Apply XYZ"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, UpdateWaypoint));
        AddButton(Row, TEXT("Remove"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, RemoveWaypoint));
        Row = AddRow();
        AddButton(Row, TEXT("Move up"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, Earlier));
        AddButton(Row, TEXT("Move down"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, Later));

        AddText(TEXT("View and simulation"), 14);
        Row = AddRow();
        AddButton(Row, TEXT("Top view"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, TopView));
        AddButton(Row, TEXT("3D view"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, ObliqueView));
        AddButton(Row, TEXT("Play"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, PlayRoute));
        AddButton(Row, TEXT("Stop"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, StopRoute));
        AddText(TEXT("Point size  ·  Right drag to pan  ·  Scroll to zoom"));
        USlider* PointSize = WidgetTree->ConstructWidget<USlider>();
        PointSize->SetValue((1.2f - 0.4f) / 3.0f);
        PointSize->OnValueChanged.AddDynamic(this, &UPlannerPanel::PointSizeChanged);
        Body->AddChildToVerticalBox(PointSize)->SetPadding(FMargin(0, 2, 0, 6));
        AddButton(AddRow(), TEXT("Check route"), GET_FUNCTION_NAME_CHECKED(UPlannerPanel, CheckRoute));
        Checks = AddText(TEXT("Open a project and check its route."));
        AddText(TEXT("EPSG:5897 / Survey Z (m) · Design and simulation"), 10);
    }
    return Super::RebuildWidget();
}

UTextBlock* UPlannerPanel::AddText(const FString& Value, int32 Size)
{
    UTextBlock* Label = WidgetTree->ConstructWidget<UTextBlock>();
    Label->SetText(Text(Value));
    FSlateFontInfo Font = Label->GetFont();
    Font.Size = Size;
    Label->SetFont(Font);
    Label->SetAutoWrapText(true);
    Body->AddChildToVerticalBox(Label)->SetPadding(FMargin(0, 4, 0, 2));
    return Label;
}

UHorizontalBox* UPlannerPanel::AddRow()
{
    UHorizontalBox* Row = WidgetTree->ConstructWidget<UHorizontalBox>();
    Body->AddChildToVerticalBox(Row)->SetPadding(FMargin(0, 2));
    return Row;
}

UEditableTextBox* UPlannerPanel::AddField(UHorizontalBox* Row, const FString& Hint, const FString& Value)
{
    UEditableTextBox* Field = WidgetTree->ConstructWidget<UEditableTextBox>();
    Field->SetText(Text(Value));
    Field->SetHintText(Text(Hint));
    UHorizontalBoxSlot* Slot = Row->AddChildToHorizontalBox(Field);
    Slot->SetSize(FSlateChildSize(ESlateSizeRule::Fill));
    Slot->SetPadding(FMargin(0, 0, 5, 0));
    return Field;
}

void UPlannerPanel::AddButton(UHorizontalBox* Row, const FString& Caption, FName Callback)
{
    UButton* Button = WidgetTree->ConstructWidget<UButton>();
    UTextBlock* Label = WidgetTree->ConstructWidget<UTextBlock>();
    Label->SetText(Text(Caption));
    FSlateFontInfo Font = Label->GetFont();
    Font.Size = 11;
    Label->SetFont(Font);
    Label->SetColorAndOpacity(FSlateColor(FLinearColor(0.88f, 0.94f, 0.96f)));
    Button->AddChild(Label);
    FScriptDelegate Delegate;
    Delegate.BindUFunction(this, Callback);
    Button->OnClicked.Add(Delegate);
    Row->AddChildToHorizontalBox(Button)->SetPadding(FMargin(0, 0, 5, 0));
}

APlannerController* UPlannerPanel::Controller() const { return CastChecked<APlannerController>(GetOwningPlayer()); }
void UPlannerPanel::Report(const FString& Value) { if (Status) Status->SetText(Text(Value)); }
void UPlannerPanel::ShowChecks(const FString& Value) { if (Checks) Checks->SetText(Text(Value)); }

void UPlannerPanel::SetProjects(const TArray<FString>& Labels, const TArray<FString>& Ids)
{
    const int32 Previous = Projects->GetSelectedIndex();
    const FString SelectedId = ProjectIds.IsValidIndex(Previous) ? ProjectIds[Previous] : TEXT("example");
    ProjectIds = Ids;
    Projects->ClearOptions();
    for (const FString& Option : Labels) Projects->AddOption(Option);
    const int32 Current = ProjectIds.IndexOfByKey(SelectedId);
    if (Labels.IsValidIndex(Current)) Projects->SetSelectedIndex(Current);
    else if (!Labels.IsEmpty()) Projects->SetSelectedIndex(0);
}

void UPlannerPanel::RefreshProject()
{
    const auto Project = Controller()->GetProject();
    const auto Route = Controller()->GetRoute();
    if (!Project || !Route) return;
    TGuardValue<bool> Guard(bRefreshing, true);
    ProjectName->SetText(Text(Project->GetStringField(TEXT("name"))));
    Speed->SetText(Decimal(Route->GetNumberField(TEXT("speed_mps"))));
    Clearance->SetText(Decimal(Route->GetNumberField(TEXT("clearance_m"))));
    FString Active;
    Route->TryGetStringField(TEXT("corridor_id"), Active);
    Corridors->ClearOptions();
    CorridorIds.Reset();
    Corridors->AddOption(TEXT("Choose route corridor"));
    CorridorIds.Add(FString());
    for (const auto& Value : Project->GetArrayField(TEXT("corridors")))
    {
        const auto Corridor = Value->AsObject();
        if (!Corridor) continue;
        CorridorIds.Add(Corridor->GetStringField(TEXT("id")));
        Corridors->AddOption(FString::Printf(TEXT("%d. %s"), CorridorIds.Num() - 1, *Corridor->GetStringField(TEXT("name"))));
    }
    Corridors->SetSelectedIndex(FMath::Max(CorridorIds.IndexOfByKey(Active), 0));
    RefreshWaypoints();
}

void UPlannerPanel::RefreshWaypoints()
{
    TGuardValue<bool> Guard(bRefreshing, true);
    WaypointList->ClearOptions();
    WaypointList->AddOption(TEXT("New waypoint"));
    const TArray<FVector>& Waypoints = Controller()->GetWaypoints();
    for (int32 Index = 0; Index < Waypoints.Num(); ++Index)
        WaypointList->AddOption(FString::Printf(TEXT("Waypoint %d"), Index + 1));
    const int32 Index = Controller()->GetSelected();
    WaypointList->SetSelectedIndex(Index + 1);
    if (Waypoints.IsValidIndex(Index))
    {
        X->SetText(Decimal(Waypoints[Index].X));
        Y->SetText(Decimal(Waypoints[Index].Y));
        Z->SetText(Decimal(Waypoints[Index].Z));
    }
}

bool UPlannerPanel::ReadWaypoint(FVector& Point) const
{
    return ReadNumber(X, Point.X) && ReadNumber(Y, Point.Y) && ReadAltitude(Point.Z);
}

bool UPlannerPanel::ReadAltitude(double& Altitude) const { return ReadNumber(Z, Altitude); }

bool UPlannerPanel::ReadSettings() const
{
    if (!Controller()->GetProject()) return false;
    double SpeedValue = 0, ClearanceValue = 0;
    const FString Name = ProjectName->GetText().ToString().TrimStartAndEnd();
    if (Name.IsEmpty() || Name.Len() > 120 || !ReadNumber(Speed, SpeedValue) || SpeedValue <= 0 ||
        !ReadNumber(Clearance, ClearanceValue) || ClearanceValue < 0)
        return false;
    Controller()->SetSettings(Name, SpeedValue, ClearanceValue);
    return true;
}

void UPlannerPanel::OpenShared()
{
    const int32 Index = Projects->GetSelectedIndex();
    if (ProjectIds.IsValidIndex(Index)) Controller()->OpenShared(ProjectIds[Index]);
    else Report(TEXT("Choose a shared project first."));
}

void UPlannerPanel::ListShared() { Controller()->ListProjects(); }
void UPlannerPanel::OpenJson() { Controller()->OpenJson(JsonPath->GetText().ToString()); }
void UPlannerPanel::TopView() { Controller()->SetOblique(false); }
void UPlannerPanel::ObliqueView() { Controller()->SetOblique(true); }
void UPlannerPanel::PlaceWaypoint() { Controller()->TogglePlacement(); }
void UPlannerPanel::StopRoute() { Controller()->StopRoute(); }
void UPlannerPanel::RemoveWaypoint() { Controller()->RemoveWaypoint(); }
void UPlannerPanel::Earlier() { Controller()->MoveWaypoint(-1); }
void UPlannerPanel::Later() { Controller()->MoveWaypoint(1); }
void UPlannerPanel::PointSizeChanged(float Value) { Controller()->SetPointSize(Value); }

void UPlannerPanel::SaveShared() { if (ReadSettings()) Controller()->SaveShared(); else Report(TEXT("Open a project and check name, speed and clearance.")); }
void UPlannerPanel::SaveJson() { if (ReadSettings()) Controller()->SaveJson(); else Report(TEXT("Open a project and check name, speed and clearance.")); }
void UPlannerPanel::SaveCsv() { if (ReadSettings()) Controller()->SaveCsv(); else Report(TEXT("Open a project and check name, speed and clearance.")); }
void UPlannerPanel::CheckRoute() { if (ReadSettings()) Controller()->CheckRoute(); else Report(TEXT("Open a project and check name, speed and clearance.")); }
void UPlannerPanel::PlayRoute() { if (ReadSettings()) Controller()->PlayRoute(); else Report(TEXT("Open a project and check name, speed and clearance.")); }

void UPlannerPanel::UpdateWaypoint()
{
    FVector Point;
    if (ReadWaypoint(Point)) Controller()->WriteWaypoint(Point);
    else Report(TEXT("Enter numeric X, Y and Z values."));
}

void UPlannerPanel::WaypointSelected(FString, ESelectInfo::Type)
{
    if (bRefreshing) return;
    const int32 Index = WaypointList->GetSelectedIndex() - 1;
    Controller()->SelectWaypoint(Index >= 0 ? Index : INDEX_NONE);
    const auto& Waypoints = Controller()->GetWaypoints();
    if (Waypoints.IsValidIndex(Index))
    {
        X->SetText(Decimal(Waypoints[Index].X));
        Y->SetText(Decimal(Waypoints[Index].Y));
        Z->SetText(Decimal(Waypoints[Index].Z));
    }
}

void UPlannerPanel::CorridorSelected(FString, ESelectInfo::Type)
{
    if (bRefreshing) return;
    const int32 Index = Corridors->GetSelectedIndex();
    if (CorridorIds.IsValidIndex(Index)) Controller()->SelectCorridor(CorridorIds[Index]);
}
