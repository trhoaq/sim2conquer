"""Run from UE's Python console once to create an editor level for the planner."""
import unreal


package = "/Game/Maps/Planner"
levels = unreal.get_editor_subsystem(unreal.LevelEditorSubsystem)
if unreal.EditorAssetLibrary.does_asset_exist(package):
    if not levels.load_level(package):
        raise RuntimeError(f"Could not open {package}")
else:
    if not unreal.EditorAssetLibrary.does_directory_exist("/Game/Maps"):
        unreal.EditorAssetLibrary.make_directory("/Game/Maps")
    if not levels.new_level(package) or not levels.save_current_level():
        raise RuntimeError(f"Could not create {package}")
unreal.log("Planner level is open. Click Play to load the RGB point cloud and controls.")
